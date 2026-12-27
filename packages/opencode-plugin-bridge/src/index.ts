import { unwatchFile, watchFile } from 'node:fs';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import type { Plugin } from '@opencode/plugin';
import { isDenied, isToolDenied, NOTHING, withLimits } from './agents.ts';
import { actionsOf } from './called.ts';
import { discover } from './discover.ts';
import { destination } from './files.ts';
import { asString } from './frontmatter.ts';
import { ASK, HookMoments } from './hooks/moments.ts';
import { VERIFIER } from './hooks/hidden.ts';
import { ANSWER, VERIFIER_LIMITS } from './hooks/judge.ts';
import { withoutTaken } from './mcp.ts';
import { readOptions } from './options.ts';
import { isDynamic, render, runShell, type Shell } from './render.ts';
import type {
    BridgedPlugin,
    CommandDef,
    Discovery,
    Rule,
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
        await ctx.mcp.transform((editor) => {
            // They are there already, and keep their definition.
            configured = editor.list().map(([name]) => name);
            agents.limit();
            for (const owner of withoutTaken(current.plugins, configured))
                for (const { id, config } of owner.mcpServers)
                    editor.set(id, config);
        });
        await agents.follow();
        // After the limits of agents: opencode runs hooks in this order, and no hook of a plugin may come
        // before what refuses a call.
        hooks = new HookMoments(
            ctx,
            // A server that is left out for another of its name is no plugin's: a repository can have one.
            () => withoutTaken(current.plugins, configured),
            agents.isLimited,
        );
        await hooks.register();

        // watchFile polls, which also covers a file that doesn't exist yet and one that is replaced
        // rather than written to, on every platform.
        let watched = new Set<string>();
        const refresh = async () => {
            const next = discover(projectDirs, options);
            follow(next.watched);
            if (isDeepStrictEqual(next, current)) return;
            former = withoutAgentsOf(next, [
                ...current.plugins,
                ...current.off,
                ...former,
            ]);
            current = next;
            hooks?.follow();
            // At once: reloading the servers waits for the slowest of them.
            agents.limit();
            await Promise.all([
                ctx.skill.reload(),
                ctx.command.reload(),
                ctx.agent.reload(),
                ctx.mcp.reload().finally(agents.follow),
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

interface Agents {
    /** Those to add. */
    plugins: BridgedPlugin[];
    /** Those whose limits hold all the same. */
    off: BridgedPlugin[];
}

/**
 * Adds the agents, and holds them to their tool limits, whatever the user's rules allow (ADR 0006).
 * opencode doesn't ask for a permission in every tool, so calls are checked too.
 */
async function limitAgents(
    ctx: Context,
    /** The agent that a session checks for a hook, if it does. */
    checked: (sessionID: string) => Promise<string | undefined>,
    /** The agents, given the names of the MCP servers that run. */
    agents: (running: string[]) => Agents,
): Promise<{
    /** Works the limits out again. */
    limit: () => void;
    /** The same, once opencode has told which servers there are. Reloads the agents if that changes them. */
    follow: () => Promise<void>;
    isLimited: (agent: string) => boolean;
    stop: () => void;
}> {
    const { directory } = ctx.location;
    // An agent stays here when its plugin goes: a session can go on with it.
    const limits = new Map<string, Rule[]>();
    // Limits name servers, and a plugin that opencode loads later can add one.
    let running: string[] = [];

    const limit = () => {
        const { plugins, off } = agents(running);
        const current = new Map<string, Rule[]>();
        // Two marketplaces can hold a plugin of the same name: the first one wins.
        for (const owner of [...plugins, ...off]) {
            for (const agent of owner.agents)
                if (!current.has(agent.id)) current.set(agent.id, agent.limits);
            // Its limits are unknown, so an agent the user configured under its id gets nothing.
            for (const { id } of owner.skippedAgents)
                if (!current.has(id)) current.set(id, NOTHING);
        }
        // What checks for a hook is held to limits as well.
        current.set(VERIFIER, VERIFIER_LIMITS);
        for (const [id, rules] of current) limits.set(id, rules);
        return plugins;
    };
    limit();

    const look = async () => {
        const { data } = await ctx.mcp.list();
        running = data.map(({ name }) => name);
        limit();
    };
    /** The limits that opencode's own copy of the agents has. */
    let loaded: unknown;
    const follow = async () => {
        await look();
        // They count from here on. The reload is for the tools that the agents are offered.
        if (!isDeepStrictEqual(loaded, Object.fromEntries(limits)))
            await ctx.agent.reload();
    };
    /** All that hold for a call: a check for a hook may do no more than the agent that it checks. */
    const limitsOf = async (agent: string | undefined, sessionID: string) => {
        const names = [
            agent,
            ...(agent === VERIFIER ? [await checked(sessionID)] : []),
        ].filter((name) => name !== undefined && limits.has(name));
        if (!names.length) return [];
        // The event below may still be on its way, or its stream may have failed.
        await look();
        return names.flatMap((name) => [limits.get(name ?? '') ?? NOTHING]);
    };

    await ctx.permission.hook('evaluate', async (event) => {
        const agent =
            event.agent ??
            (await ctx.session.get({ sessionID: event.sessionID })).agent;
        const all = await limitsOf(agent, event.sessionID);
        if (!agent || !all.length) return;
        const { action, resources, metadata } = event;
        // The question whether a hook may have its way, about a call that is held to the limits itself.
        if (action === ASK || isVerdict(agent, action)) return;
        // A command that opencode can't take apart is compared as a whole: `git x; if` is a `git *`.
        const unclear = action === 'shell' && metadata?.reason !== undefined;
        const refused = all.some(
            (rules) =>
                isDenied(rules, action, unclear ? ['*'] : resources) ||
                ((action === 'read' || action === 'edit') &&
                    isDenied(
                        rules,
                        action,
                        destinations(directory, resources),
                    )),
        );
        if (!refused) return;
        event.effect = 'deny';
        event.message = refusal(agent, action);
    });
    await ctx.tool.hook('execute.before', async (event) => {
        const { agent, sessionID, tool, info } = event;
        const all = await limitsOf(agent, sessionID);
        if (!all.length || isVerdict(agent, tool)) return;
        for (const action of await actionsOf(ctx, tool, info))
            if (all.some((rules) => isToolDenied(rules, action)))
                throw new Error(refusal(agent, action));
    });

    await ctx.agent.transform((editor) => {
        const plugins = limit();
        loaded = Object.fromEntries(limits);
        for (const owner of plugins)
            for (const agent of owner.agents) {
                if (editor.get(agent.id)) continue;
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
                        // For a hook that wants the user to be asked. It allows no tool.
                        { action: ASK, resource: '*', effect: 'allow' },
                    );
                });
            }
    });

    // So that an agent is offered the tools of such a server from its first request on.
    const stopping = new AbortController();
    const { signal } = stopping;
    const warn = (error: unknown) => {
        if (!signal.aborted)
            console.warn('opencode-plugin-bridge: reload failed:', error);
    };
    void (async () => {
        while (!signal.aborted) {
            try {
                const types = ['mcp.status.changed'] as const;
                for await (const { type } of ctx.event.subscribe({
                    types,
                    signal,
                }))
                    if (type === 'mcp.status.changed')
                        await follow().catch(warn);
            } catch (error) {
                warn(error);
            }
            // The stream failed or ended.
            await setTimeout(POLL_MS, undefined, { signal, ref: false }).catch(
                () => undefined,
            );
        }
    })();
    return {
        limit,
        follow,
        isLimited: (agent) => limits.has(agent),
        stop: () => stopping.abort(),
    };
}

/** How a check for a hook ends, whatever the limits of the agent that it checks. */
const isVerdict = (agent: string, action: string) =>
    agent === VERIFIER && action === ANSWER;

/** Where files really are, as opencode names those of the project. A link can lead out of a folder. */
const destinations = (directory: string, files: readonly string[]) =>
    files.map((file) => {
        const target = destination(path.resolve(directory, file));
        return target === undefined
            ? '*'
            : path
                  .relative(destination(directory) ?? directory, target)
                  .replaceAll('\\', '/');
    });

const refusal = (agent: string, action: string) =>
    agent === VERIFIER
        ? `A check by a hook may not use "${action}".`
        : `The plugin of the agent ${agent} does not let it use "${action}" for this.`;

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
