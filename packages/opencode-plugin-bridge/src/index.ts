import { unwatchFile, watchFile } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import type { Plugin } from '@opencode/plugin';
import { withLimits } from './agents.ts';
import { Approvals } from './approvals.ts';
import { discover } from './discover.ts';
import { asString } from './frontmatter.ts';
import { HookMoments } from './hooks/moments.ts';
import { startBridge } from './hooks/next-bridge.ts';
import { limitAgents } from './limits.ts';
import { withoutTaken } from './mcp.ts';
import { readOptions } from './options.ts';
import { isDynamic, render, runShell, type Shell } from './render.ts';
import type {
    BridgedPlugin,
    CommandDef,
    Discovery,
    SkillDef,
} from './types.ts';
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
        // A call can still wait for hooks of the last one.
        startBridge(directory, [...current.plugins, ...current.guards]);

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

        // The names of the user's own MCP servers, which only the editor knows.
        let configured: string[] = [];
        // All that were ever there: a server goes on for a while after its plugin was turned off.
        const bridged = new Set<string>();
        // Agents that are gone from their plugin, or with it: a session can go on with one.
        let former: BridgedPlugin[] = [];
        let hooks: HookMoments | undefined = undefined;
        const checked = async (id: string) => hooks?.checkedAgent(id);
        const agents = await limitAgents(ctx, checked, (running) => {
            const { plugins } = current;
            const off = [...current.off, ...former];
            const kept = withoutTaken(plugins, configured);
            for (const { mcpServers } of kept)
                for (const { id } of mcpServers) bridged.add(id);
            const all = withLimits(
                [...kept, ...off],
                [
                    ...configured,
                    // What another plugin of opencode adds counts as the user's.
                    ...running.filter((name) => !bridged.has(name)),
                ],
                [...bridged],
            );
            return {
                plugins: all.slice(0, plugins.length),
                off: all.slice(plugins.length),
            };
        });
        const approvals = new Approvals();
        const running = () => withoutTaken(current.plugins, configured);
        await ctx.mcp.transform((editor) => {
            // They are there already, and keep their definition.
            configured = editor.list().map(([name]) => name);
            agents.limit();
            approvals.follow(running(), configured);
            for (const owner of running())
                for (const { id, config } of owner.mcpServers)
                    editor.set(id, config);
        });
        await agents.follow();
        await approvals.register(ctx);
        // After the limits of agents: opencode runs hooks in this order, and no hook of a plugin may come
        // before what refuses a call.
        hooks = new HookMoments(
            ctx,
            // A server that is left out for another of its name is no plugin's: a repository can have one.
            () => [...running(), ...current.guards],
            agents.isLimited,
            (action) => approvals.asks(action),
        );
        await hooks.register();

        // watchFile polls, which also covers a file that doesn't exist yet and one that is replaced
        // rather than written to, on every platform.
        let watched = new Set<string>();
        const refresh = async () => {
            const next = discover(projectDirs, options);
            follow(next.watched);
            if (isSame(next, current)) return;
            former = withoutAgentsOf(next, [
                ...current.plugins,
                ...current.off,
                ...former,
            ]);
            current = next;
            hooks?.follow();
            // At once: reloading the servers waits for the slowest of them.
            agents.limit();
            approvals.follow(running(), configured);
            const reloadServers = async () => {
                await ctx.mcp.reload();
                // A later change waits for a reload of its own.
                if (current === next) approvals.forget(running());
            };
            await Promise.all([
                ctx.skill.reload(),
                ctx.command.reload(),
                ctx.agent.reload(),
                reloadServers().finally(agents.follow),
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
        return async () => {
            follow([]);
            agents.stop();
            await hooks?.stop();
        };
    },
};

export default plugin;

/** A field of a hook can be nested too deep to be compared. Then a reload too many is better than one too few. */
function isSame(one: Discovery, other: Discovery): boolean {
    try {
        return isDeepStrictEqual(one, other);
    } catch (error) {
        if (error instanceof RangeError) return false;
        throw error;
    }
}

/** What these plugins have in agents that the discovery doesn't know. */
function withoutAgentsOf(
    { plugins, off }: Discovery,
    others: BridgedPlugin[],
): BridgedPlugin[] {
    const known = new Set(
        [...plugins, ...off].flatMap(({ agents, skippedAgents }) =>
            [...agents, ...skippedAgents].map(({ id }) => id),
        ),
    );
    const isGone = ({ id }: { id: string }) =>
        !known.has(id) && Boolean(known.add(id));
    return others
        .map((plugin) => ({
            ...plugin,
            agents: plugin.agents.filter(isGone),
            skippedAgents: plugin.skippedAgents.filter(isGone),
            mcpServers: [],
        }))
        .filter(({ agents, skippedAgents }) =>
            Boolean(agents.length + skippedAgents.length),
        );
}

/** opencode brands its ids; the bridge builds those of its skills from plain strings. */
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
        content:
            owner.harness === 'codex'
                ? skill.body
                : substitute(skill.body, owner, projectDir, skill.path),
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
    // Codex CLI hands over a skill as it is written, next to the prompt.
    if (isSkill && (owner.harness === 'codex' || !isDynamic(item.body, names)))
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
