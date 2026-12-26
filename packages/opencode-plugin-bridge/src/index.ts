import { unwatchFile, watchFile } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import type { Plugin } from '@opencode/plugin';
import { discover } from './discover.ts';
import { asString } from './frontmatter.ts';
import { withoutTaken } from './mcp.ts';
import { readOptions } from './options.ts';
import { isDynamic, render, runShell, type Shell } from './render.ts';
import type { BridgedPlugin, CommandDef, SkillDef } from './types.ts';
import { substitute } from './variables.ts';

type Context = Plugin.Context;
type SkillInfo = Parameters<
    Parameters<Parameters<Context['skill']['transform']>[0]>[0]['add']
>[0];

const POLL_MS = 1000;

const plugin: Plugin.Plugin = {
    id: 'opencode-plugin-bridge',
    setup: async (ctx) => {
        const options = readOptions(ctx.options);
        const { directory, project } = ctx.location;
        const projectDirs = [...new Set([project.directory, directory])];
        let current = discover(projectDirs, options);

        await ctx.skill.transform((editor) => {
            // Two marketplaces can hold a plugin of the same name: the first one wins.
            for (const owner of current.plugins)
                for (const skill of owner.skills)
                    if (!editor.get(skill.id))
                        editor.add(toSkill(owner, skill, directory));
        });

        await ctx.command.transform((editor) => {
            const taken = new Set<string>();
            for (const owner of current.plugins) {
                const skills = owner.skills.filter(
                    (skill) => skill.userInvocable,
                );
                for (const item of [...skills, ...owner.commands]) {
                    if (taken.has(item.id)) continue;
                    taken.add(item.id);
                    editor.add({
                        name: item.id,
                        ...(item.description
                            ? { description: item.description }
                            : {}),
                        execute: async ({ sessionID, prompt, delivery }) => {
                            const started = await start(
                                owner,
                                item,
                                prompt.text,
                                directory,
                                sessionID,
                                options.shell,
                            );
                            await ctx.session.prompt({
                                ...prompt,
                                sessionID,
                                delivery,
                                text: started.text,
                                ...(started.attach
                                    ? {
                                          skills: [
                                              ...(prompt.skills ?? []),
                                              { id: toId(item.id) },
                                          ],
                                      }
                                    : {}),
                            });
                        },
                    });
                }
            }
        });

        await ctx.mcp.transform((editor) => {
            // The user's own servers are there already, and keep their definition.
            const configured = editor.list().map(([name]) => name);
            for (const owner of withoutTaken(current.plugins, configured))
                for (const { id, config } of owner.mcpServers)
                    editor.set(id, config);
        });

        // watchFile polls, which also covers a file that doesn't exist yet and one that is replaced
        // rather than written to, on every platform.
        let watched = new Set<string>();
        const refresh = async () => {
            const next = discover(projectDirs, options);
            follow(next.watched);
            if (isDeepStrictEqual(next, current)) return;
            current = next;
            await Promise.all([
                ctx.skill.reload(),
                ctx.command.reload(),
                ctx.mcp.reload(),
            ]);
        };
        const onChange = () =>
            void refresh().catch((error: unknown) =>
                console.warn('opencode-plugin-bridge: reload failed:', error),
            );
        const follow = (files: string[]) => {
            for (const file of files)
                if (!watched.has(file))
                    watchFile(
                        file,
                        { interval: POLL_MS, persistent: false },
                        onChange,
                    );
            for (const file of watched)
                if (!files.includes(file)) unwatchFile(file, onChange);
            watched = new Set(files);
        };
        follow(current.watched);
        return () => follow([]);
    },
};

export default plugin;

/** opencode brands its ids; the bridge builds them from plain strings, here only. */
const toId = (id: string) => id as SkillInfo['id'];

function toSkill(
    owner: BridgedPlugin,
    skill: SkillDef,
    projectDir: string,
): SkillInfo {
    return {
        id: toId(skill.id),
        name: skill.id as SkillInfo['name'],
        ...(skill.description ? { description: skill.description } : {}),
        ...(skill.modelInvocable ? {} : { autoinvoke: false }),
        path: skill.path as SkillInfo['path'],
        content: substitute(skill.body, owner, projectDir, skill.path),
    };
}

/** The prompt for a skill or command the user started, and whether to attach the skill itself. */
async function start(
    owner: BridgedPlugin,
    item: SkillDef | CommandDef,
    input: string,
    projectDir: string,
    sessionID: string,
    allowShell: boolean,
): Promise<{ text: string; attach: boolean }> {
    const isSkill = 'modelInvocable' in item;
    const names = argumentNames(item.frontmatter.arguments);
    if (isSkill && !isDynamic(item.body, names))
        return {
            text: input.trim() || `Use the ${item.id} skill.`,
            attach: true,
        };

    const shell: Shell =
        item.frontmatter.shell === 'powershell' ? 'powershell' : 'bash';
    const env = {
        ...process.env,
        CLAUDE_PLUGIN_ROOT: owner.root,
        CLAUDE_PLUGIN_DATA: owner.dataDir,
        CLAUDE_PROJECT_DIR: projectDir,
        CLAUDE_SESSION_ID: sessionID,
    };
    const body = substitute(item.body, owner, projectDir, item.path).replaceAll(
        '${CLAUDE_SESSION_ID}',
        sessionID,
    );
    const text = await render(body, input, {
        names,
        shell,
        // Embedded commands are Claude Code syntax: Copilot's docs define none.
        ...(allowShell && owner.harness === 'claude'
            ? {
                  run: (command) =>
                      runShell(shell, command, { cwd: projectDir, env }),
              }
            : {}),
    });
    if (!isSkill) return { text, attach: false };
    const directory = item.path.replace(/[\\/]SKILL\.md$/i, '');
    return {
        text: `Follow the ${item.id} skill.\n\n${text}\n\nBase directory for this skill: ${directory}`,
        attach: false,
    };
}

function argumentNames(value: unknown): string[] {
    if (Array.isArray(value)) return value.map(String);
    return asString(value)?.split(/[\s,]+/) ?? [];
}
