import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import type { Plugin } from '@opencode/plugin';
import { isRecord } from '../frontmatter.ts';
import { toolPrefix } from '../mcp.ts';
import type { BridgedPlugin } from '../types.ts';
import { claudeReply, type Reply } from './answers.ts';
import { labelOf } from './command.ts';
import type { Runner } from './engine.ts';
import { textIn } from './tools.ts';

/** Who calls for a hook when the agent of the session can't: only the user's rules hold for it. */
const CALLER = 'opencode-plugin-bridge:caller';

const CHECK_MS = 100;
const LATE_MS = 5000;

/** Fills `${path.to.field}` in every text of a value, from the hook's input. */
export function fillPaths(value: unknown, input: object): unknown {
    if (typeof value === 'string')
        return value.replace(/\$\{([^}]*)\}/g, (_, path: string) => {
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
        });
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
 * Calls the tools that `mcp_tool` hooks of Claude Code name. The user's rules hold for these calls. An
 * agent's limits don't: the call is the hook's, not the agent's, and a check that they stop wouldn't guard.
 */
export class ToolCalls {
    /** Those that run now, by the id opencode knows them by. */
    private readonly ids = new Set<string>();
    private readonly missing = new Set<string>();

    constructor(
        private readonly ctx: Plugin.Context,
        private readonly plugins: () => BridgedPlugin[],
        private readonly isLimited: (agent: string) => boolean,
    ) {}

    /** Adds the agent for such calls. No model ever runs as it. */
    async register(): Promise<void> {
        await this.ctx.agent.transform((editor) => {
            const isNeeded = this.plugins().some(({ hooks }) =>
                hooks.some(({ type }) => type === 'mcp_tool'),
            );
            if (isNeeded)
                editor.update(CALLER, (info) => {
                    info.mode = 'subagent';
                    info.hidden = true;
                    info.description = 'Calls tools for the hooks of plugins';
                });
        });
    }

    /** Whether a call is a hook's own, so that no hook runs on it. */
    has(id: string | undefined): boolean {
        return id !== undefined && this.ids.has(id);
    }

    readonly run: Runner = async (_, hook, input, surroundings) => {
        const { signal, timeoutMs, moment } = surroundings;
        const { handler } = hook;
        const timeout =
            timeoutMs === undefined
                ? undefined
                : AbortSignal.timeout(Math.min(timeoutMs, 2 ** 31 - 1));
        const both = AbortSignal.any([signal, ...(timeout ? [timeout] : [])]);
        const id = `hook_${randomUUID()}`;
        this.ids.add(id);
        let reply: Reply;
        try {
            const call = this.call(
                String(handler.server),
                String(handler.tool),
                fillPaths(handler.input ?? {}, input),
                { sessionID: moment.source?.root, id, signal: both },
            );
            // A server can ignore that the call has ended.
            const ended = new Promise<never>((_, reject) => {
                both.addEventListener('abort', () =>
                    reject(new Error('timed out')),
                );
            });
            reply = { stdout: await Promise.race([call, ended]) };
        } catch (error) {
            reply = {
                error: error instanceof Error ? error.message : String(error),
                timedOut: timeout?.aborted === true,
            };
        } finally {
            this.ids.delete(id);
        }
        return signal.aborted
            ? {}
            : claudeReply(hook, { label: labelOf(hook) }, reply);
    };

    /** The name that opencode has a server under. A plugin's own needs its full name, as in Claude Code. */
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
    private async find(server: string, tool: string, signal: AbortSignal) {
        const name = this.serverName(server);
        const label = `${server}/${tool}`;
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
                (status === undefined && server.startsWith('plugin:') && name);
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
        server: string,
        tool: string,
        input: unknown,
        {
            sessionID,
            id,
            signal,
        }: {
            sessionID: string | undefined;
            id: string;
            signal: AbortSignal;
        },
    ): Promise<string> {
        const target = await this.find(server, tool, signal);
        const session = await this.ctx.session.get({
            sessionID: sessionID as never,
        });
        const { data } = await this.ctx.agent.list();
        const agent = session.agent ?? data[0]?.id;
        // One of a plugin has limits of its own, and one that is gone may do nothing.
        const isUsable =
            agent !== undefined &&
            !this.isLimited(agent) &&
            data.some(({ id }) => id === agent);
        const { content } = await target.execute(input as never, {
            sessionID: sessionID as never,
            // Whose rules hold.
            agent: (isUsable ? agent : CALLER) as never,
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
