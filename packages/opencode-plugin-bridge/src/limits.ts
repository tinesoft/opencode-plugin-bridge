import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { Plugin } from '@opencode/plugin';
import { isDenied, isToolDenied, NOTHING } from './agents.ts';
import { actionsOf } from './called.ts';
import { followEvents } from './events.ts';
import { destination } from './files.ts';
import { VERIFIER } from './hooks/hidden.ts';
import { ANSWER, VERIFIER_LIMITS } from './hooks/judge.ts';
import { ASK } from './hooks/moments.ts';
import type { BridgedPlugin, Rule } from './types.ts';
import { substitute } from './variables.ts';

type Context = Plugin.Context;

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
export async function limitAgents(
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
    void followEvents(
        ctx,
        ['mcp.status.changed'],
        signal,
        () => follow().catch(warn),
        warn,
    );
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
