import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import type { Plugin } from '@opencode/plugin';
import { isRecord } from '../frontmatter.ts';
import { ownServer, toolPrefix } from '../mcp.ts';
import { effectOf } from '../agents.ts';
import { aborted, Countdown } from '../time.ts';
import type { BridgedPlugin, Rule } from '../types.ts';
import { claudeReply, type Reply } from './answers.ts';
import { codexAnswer } from './codex-answers.ts';
import { approvedRootOf, labelOf } from './command.ts';
import type { Moment, Runner } from './engine.ts';
import { CALLER } from './hidden.ts';
import { textIn } from './tools.ts';

const CHECK_MS = 100;
const LATE_MS = 5000;

/** Fills `${path.to.field}` in every text of a value, from the hook's input. */
export function fillPaths(value: unknown, input: object): unknown {
    if (typeof value === 'string') {
        // Without what follows the last `}`: for each `${` in it, the search would go to the end of the text.
        const end = value.lastIndexOf('}') + 1;
        const fill = (_: string, path: string) => {
            const found = path
                .split('.')
                .reduce<unknown>(
                    (at, name) =>
                        (isRecord(at) || Array.isArray(at)) &&
                        Object.hasOwn(at, name)
                            ? (at as Record<string, unknown>)[name]
                            : undefined,
                    input,
                );
            return found === undefined || found === null
                ? ''
                : typeof found === 'object'
                  ? JSON.stringify(found)
                  : String(found);
        };
        return (
            value.slice(0, end).replace(/\$\{([^}]*)\}/g, fill) +
            value.slice(end)
        );
    }
    if (Array.isArray(value))
        return value.map((item) => fillPaths(item, input));
    if (!isRecord(value)) return value;
    return Object.fromEntries(
        Object.entries(value).map(([name, item]) => [
            name,
            fillPaths(item, input),
        ]),
    );
}

/**
 * The same as Codex CLI does it: a text that is only a path takes on the type of what it leads to, and a path
 * that leads nowhere is a failure.
 */
export function fillCodexPaths(value: unknown, input: object): unknown {
    if (typeof value === 'string') {
        const find = (path: string) =>
            path.split('.').reduce<unknown>((at, name) => {
                if (!isRecord(at) || !Object.hasOwn(at, name))
                    throw new Error(
                        `hook input placeholder \`\${${path}}\` was not found`,
                    );
                return at[name];
            }, input);
        const [, only] = /^\$\{([^{}]+)\}$/.exec(value) ?? [];
        if (only !== undefined) return find(only);
        return value.replace(/\$\{([^{}]+)\}/g, (_, path: string) => {
            const found = find(path);
            return typeof found === 'string' ? found : JSON.stringify(found);
        });
    }
    if (Array.isArray(value))
        return value.map((item) => fillCodexPaths(item, input));
    if (!isRecord(value)) return value;
    return Object.fromEntries(
        Object.entries(value).map(([name, item]) => [
            name,
            fillCodexPaths(item, input),
        ]),
    );
}

interface Server {
    /** What the hook calls it. */
    label: string;
    /** The name that opencode has it under, if it may be called. */
    name: string | undefined;
    /** Whether it is from a plugin, so that it can come a moment later. */
    isBridged: boolean;
}

/**
 * Calls the tools that `mcp_tool` hooks of Claude Code and Codex CLI name. The user's rules hold for these calls,
 * and so do the approvals that they set for a server. An agent's limits don't: the call is the hook's, not the agent's, and a check that they stop wouldn't guard.
 */
export class ToolCalls {
    /** Those that run now with the rules for them, by the id opencode knows them by. */
    private readonly calls = new Map<string, { own: Rule[]; all: Rule[] }>();
    private readonly missing = new Set<string>();

    constructor(
        private readonly ctx: Plugin.Context,
        private readonly plugins: () => BridgedPlugin[],
        private readonly isLimited: (agent: string) => boolean,
        /** The user's rules for any agent. */
        private readonly userRules: () => Rule[],
        /** Settles once these are known. */
        private readonly ready: () => Promise<void>,
        /** Whether the user wants to be asked before each call of a tool. */
        private readonly asks: (action: string) => boolean,
    ) {}

    /** Whether a call is a hook's own, so that no hook runs on it. */
    has(id: string | undefined): boolean {
        return id !== undefined && this.calls.has(id);
    }

    /**
     * What counts for a hook's own call, given what opencode makes of it. Undefined for any other call.
     * opencode knows what the user always allows, and the bridge the rules of the session it is for.
     */
    effectOf(
        id: string | undefined,
        found: Rule['effect'],
        action: string,
        resources: readonly string[],
    ): Rule['effect'] | undefined {
        const rules = id === undefined ? undefined : this.calls.get(id);
        if (!rules) return undefined;
        const effect = effectOf(rules.all, action, resources);
        const isAlwaysAllowed =
            found === 'allow' &&
            effectOf(rules.own, action, resources) === 'ask';
        const allowed = isAlwaysAllowed || effect === 'allow';
        if (effect !== 'deny' && allowed)
            return this.asks(action) ? 'ask' : 'allow';
        return effect;
    }

    readonly run: Runner = async (owner, hook, input, surroundings) => {
        const { signal, timeoutMs, moment } = surroundings;
        const { handler } = hook;
        const time = new Countdown(timeoutMs);
        const both = AbortSignal.any([signal, time.signal]);
        const id = `hook_${randomUUID()}`;
        const isCodex = hook.format === 'codex';
        let reply: Reply;
        try {
            const fill = isCodex ? fillCodexPaths : fillPaths;
            const call = this.call(
                isCodex
                    ? this.codexServer(owner, String(handler.server))
                    : this.claudeServer(String(handler.server)),
                String(handler.tool),
                fill(handler.input ?? {}, input),
                {
                    source: moment.source,
                    id,
                    signal: both,
                    ...(isCodex
                        ? {
                              isGone: async () =>
                                  (await time.without(() =>
                                      approvedRootOf(hook, signal, timeoutMs),
                                  )) === undefined,
                          }
                        : {}),
                },
            );
            // A server can ignore that the call has ended.
            const text = await Promise.race([call, aborted(both)]);
            if (text === undefined) return {};
            reply = { stdout: text };
        } catch (error) {
            reply = {
                error: error instanceof Error ? error.message : String(error),
                timedOut: time.signal.aborted,
            };
        } finally {
            time.stop();
            this.calls.delete(id);
        }
        if (signal.aborted) return {};
        return isCodex
            ? codexAnswer(hook, reply)
            : claudeReply(hook, { label: labelOf(hook) }, reply);
    };

    /**
     * A server of a Codex CLI plugin, by the name in its file: that of the hook's own plugin first. One that
     * the user or a repository gave opencode is another program, whatever its name.
     */
    private codexServer(owner: BridgedPlugin, server: string): Server {
        const others = this.plugins().filter(
            ({ harness, key }) => harness === 'codex' && key !== owner.key,
        );
        const name = [owner, ...others]
            .flatMap((plugin) =>
                plugin.mcpServers.filter(
                    ({ id }) => ownServer(plugin, id) === server,
                ),
            )
            .at(0)?.id;
        return { label: server, name, isBridged: true };
    }

    /** A plugin's own server needs its full name, as in Claude Code. */
    private claudeServer(server: string): Server {
        const isBridged = server.startsWith('plugin:');
        return { label: server, name: this.serverName(server), isBridged };
    }

    private serverName(server: string): string | undefined {
        const bridged = this.plugins().flatMap(({ harness, mcpServers }) =>
            harness === 'claude' ? mcpServers.map(({ id }) => id) : [],
        );
        if (!server.startsWith('plugin:'))
            return bridged.includes(server) ? undefined : server;
        const id = server.slice('plugin:'.length);
        return bridged.includes(id) ? id : undefined;
    }

    /**
     * The tool, once its server is there. A plugin's server and its tools can come a moment after the
     * plugin's hooks. What didn't come in that time isn't waited for again.
     */
    private async find(
        { label: server, name, isBridged }: Server,
        tool: string,
        signal: AbortSignal,
    ) {
        const label = `${name ?? server}/${tool}`;
        const until = Date.now() + (this.missing.has(label) ? 0 : LATE_MS);
        for (;;) {
            signal.throwIfAborted();
            const { data } = await this.ctx.mcp.list();
            const status = data.find((item) => item.name === name)?.status
                .status;
            // Also of a server that has died: calling it is what starts it again.
            const found =
                // Else the name could be that of a group of opencode's own tools.
                name === undefined || status === undefined
                    ? undefined
                    : (await this.ctx.tool.list()).find(
                          ({ name: own, options }) =>
                              own === tool &&
                              options?.namespace === toolPrefix(name),
                      );
            if (found) {
                this.missing.delete(label);
                return found;
            }
            const isLate =
                status === 'connected' ||
                (status === undefined && isBridged && name);
            if (status !== 'pending' && !(isLate && Date.now() < until)) {
                if (isLate) this.missing.add(label);
                throw new Error(
                    status === 'connected'
                        ? `"${server}" has no tool "${tool}"`
                        : `MCP server "${server}" is not connected`,
                );
            }
            await wait(CHECK_MS, undefined, { signal });
        }
    }

    private async call(
        server: Server,
        tool: string,
        input: unknown,
        {
            source,
            id,
            signal,
            isGone,
        }: {
            source: Moment['source'];
            id: string;
            signal: AbortSignal;
            /** Looks once more, right before the call, whether the hook may run. It throws if not. */
            isGone?: () => Promise<boolean>;
        },
    ): Promise<string | undefined> {
        const target = await this.find(server, tool, signal);
        if (!source) throw new Error('it belongs to no session');
        // The user sees a question in the session that they started.
        const sessionID = source.root;
        const session = await this.ctx.session.get({
            sessionID: sessionID as never,
        });
        const ofRoot = session.permissions ?? [];
        const { permissions = [] } = await this.ctx.session.get({
            sessionID: source.sessionID as never,
        });
        await this.ready();
        const { data } = await this.ctx.agent.list();
        const agent = session.agent ?? data[0]?.id;
        // One of a plugin has limits of its own, and one that is gone may do nothing.
        const usable =
            agent === undefined || this.isLimited(agent)
                ? undefined
                : data.find(({ id }) => id === agent);
        const caller = data.find((item) => item.id === String(CALLER));
        this.calls.set(id, {
            own: [...((usable ?? caller)?.permissions ?? []), ...ofRoot],
            all: [
                ...(usable?.permissions ?? this.userRules()),
                // A subagent's session can have more of them than the one above it.
                ...permissions,
            ],
        });
        if (await isGone?.()) return undefined;
        signal.throwIfAborted();
        const { content } = await target.execute(input as never, {
            sessionID: sessionID as never,
            // Whose rules hold.
            agent: (usable?.id ?? CALLER) as never,
            messageID: `msg_${randomUUID()}` as never,
            id: id as never,
            signal,
            progress: () => Promise.resolve(),
            // For a tool that calls others, which one of a server can't.
            tool: undefined as never,
        });
        return textIn(content);
    }
}
