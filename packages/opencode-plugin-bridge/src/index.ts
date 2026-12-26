import { unwatchFile, watchFile } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import type { Plugin } from '@opencode/plugin';
import { isDenied, isToolDenied, withLimits } from './agents.ts';
import { discover } from './discover.ts';
import { asString } from './frontmatter.ts';
import { withoutTaken } from './mcp.ts';
import { readOptions } from './options.ts';
import { isDynamic, render, runShell, type Shell } from './render.ts';
import type { BridgedPlugin, CommandDef, Rule, SkillDef } from './types.ts';
import { substitute } from './variables.ts';

type Context = Plugin.Context;
type SkillInfo = Parameters<
    Parameters<Parameters<Context['skill']['transform']>[0]>[0]['add']
>[0];

const POLL_MS = 1000;

/**
 * The last known limits of each agent, for a session that moves to a project where its plugin is off.
 * opencode loads the bridge anew for each project, so only the global object is shared.
 */
const shared = globalThis as {
    opencodePluginBridgeLimits?: Map<string, Rule[]>;
};
const limitsAnywhere = (shared.opencodePluginBridgeLimits ??= new Map());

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

        const reloadAgents = () =>
            void ctx.agent
                .reload()
                .catch((error: unknown) =>
                    console.warn(
                        'opencode-plugin-bridge: reload failed:',
                        error,
                    ),
                );
        // The names of the user's own MCP servers, which only the editor knows.
        let configured: string[] = [];
        let started = false;
        await ctx.mcp.transform((editor) => {
            // They are there already, and keep their definition.
            const names = editor.list().map(([name]) => name);
            const changed = !isDeepStrictEqual(names, configured);
            configured = names;
            // Tool limits name servers, so they change with them.
            if (started && changed) queueMicrotask(reloadAgents);
            for (const owner of withoutTaken(current.plugins, configured))
                for (const { id, config } of owner.mcpServers)
                    editor.set(id, config);
        });

        await limitAgents(ctx, () => ({
            plugins: withLimits(
                withoutTaken(current.plugins, configured),
                configured,
            ),
            directory,
        }));
        started = true;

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
            // After the MCP servers, which their tool limits name.
            await ctx.agent.reload();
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

/**
 * Adds the agents, and holds them to their tool limits, whatever the user's rules allow (ADR 0006).
 * opencode doesn't ask for a permission in every tool, so calls are checked too.
 */
async function limitAgents(
    ctx: Context,
    now: () => { plugins: BridgedPlugin[]; directory: string },
): Promise<void> {
    // An agent stays here when its plugin is disabled: a session can go on with it.
    const limits = new Map<string, Rule[]>();
    const limitsOf = (agent: string) =>
        limits.get(agent) ?? limitsAnywhere.get(agent);

    await ctx.permission.hook('evaluate', async (event) => {
        const agent =
            event.agent ??
            (await ctx.session.get({ sessionID: event.sessionID })).agent;
        const rules = agent && limitsOf(agent);
        if (!rules) return;
        const { action, resources, metadata } = event;
        // A command that opencode can't take apart is compared as a whole: `git x; eval y` is a `git *`.
        const unclear = action === 'shell' && metadata?.reason !== undefined;
        if (!isDenied(rules, action, unclear ? ['*'] : resources)) return;
        event.effect = 'deny';
        event.message = refusal(agent, action);
    });
    await ctx.tool.hook('execute.before', ({ agent, tool, info }) => {
        const action = info?.options?.permission ?? tool;
        if (isToolDenied(limitsOf(agent) ?? [], action))
            throw new Error(refusal(agent, action));
    });

    await ctx.agent.transform((editor) => {
        const { plugins, directory } = now();
        for (const owner of plugins)
            for (const agent of owner.agents) {
                // Two marketplaces can hold a plugin of the same name: the first one wins.
                if (editor.get(agent.id)) continue;
                limits.set(agent.id, agent.limits);
                limitsAnywhere.set(agent.id, agent.limits);
                editor.update(agent.id, (info) => {
                    info.mode = 'subagent';
                    if (agent.description) info.description = agent.description;
                    info.system = substitute(
                        agent.prompt,
                        owner,
                        directory,
                        agent.path,
                    );
                    if (agent.steps) info.steps = agent.steps;
                    // Like opencode's own subagents, it can't ask the user.
                    info.permissions.push(
                        { action: 'question', resource: '*', effect: 'deny' },
                        ...agent.limits,
                    );
                });
            }
    });
}

const refusal = (agent: string, action: string) =>
    `The plugin of the agent ${agent} does not let it use "${action}" for this.`;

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
