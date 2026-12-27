import { randomUUID } from 'node:crypto';
import type { Plugin } from '@opencode/plugin';
import { DELEGATION } from '../agents.ts';
import { actionsOf, type ToolInfo } from '../called.ts';
import type { BridgedPlugin, HookType, Rule } from '../types.ts';

/** Names that no config can have an entry for: one in a repository could change what a check decides. */
const nameOf = (role: string) =>
    `opencode-plugin-bridge:${role}-${randomUUID()}`;

/** The agent that `agent` hooks run as. */
export const VERIFIER = nameOf('verifier');
/** Who calls the tool of an `mcp_tool` hook when the agent of the session can't. */
export const CALLER = nameOf('caller');

const HIDDEN = [VERIFIER, CALLER];
/** The tools with which a model starts an agent, or speaks to a session. */
const STARTERS = ['subagent', ...DELEGATION];
const REFUSAL = 'This agent works for hooks only.';

const all = (effect: Rule['effect']): Rule => ({
    action: '*',
    resource: '*',
    effect,
});

/** The bridge's own agents. By themselves they may do nothing, whatever the user's rules allow. */
export class HiddenAgents {
    /** The user's rules for any agent. */
    userRules: Rule[] = [];
    private closed?: Promise<unknown>;

    constructor(
        private readonly ctx: Plugin.Context,
        private readonly plugins: () => BridgedPlugin[],
        /** Whether a session checks something for a hook. */
        private readonly isCheck: (sessionID: string) => boolean,
        /** Whether a call is a hook's own. */
        private readonly isOwnCall: (id: string | undefined) => boolean,
    ) {}

    /** Adds those that a plugin needs. */
    async register(systemOfVerifier: string, steps: number): Promise<void> {
        const needs = (wanted: HookType) =>
            this.plugins().some(({ hooks }) =>
                hooks.some(({ type }) => type === wanted),
            );
        await this.ctx.agent.transform((editor) => {
            if (needs('agent'))
                editor.update(VERIFIER, (info) => {
                    info.mode = 'subagent';
                    info.hidden = true;
                    info.description = 'Decides for the agent hooks of plugins';
                    info.system = systemOfVerifier;
                    info.steps = steps;
                });
            if (needs('mcp_tool'))
                editor.update(CALLER, (info) => {
                    info.mode = 'subagent';
                    info.hidden = true;
                    info.description = 'Calls tools for the hooks of plugins';
                });
        });
    }

    /**
     * Takes every permission from them. opencode adds the user's rules after those that an agent is made
     * with, so only what comes after the config has the last word. By the first request, the config is there.
     */
    async close(): Promise<void> {
        this.closed ??= this.ctx.agent.transform((editor) => {
            if (editor.get(VERIFIER))
                editor.update(VERIFIER, (info) => {
                    info.permissions.push(all('deny'));
                });
            if (editor.get(CALLER))
                editor.update(CALLER, (info) => {
                    this.userRules = info.permissions.map((rule) => ({
                        ...rule,
                    }));
                    // Not "deny": then opencode wouldn't ask the bridge, which knows its own calls.
                    info.permissions.push(all('ask'));
                });
        });
        try {
            await this.closed;
        } catch (error) {
            delete this.closed;
            throw error;
        }
    }

    /** Why a call by one of them is refused, if it is not for a hook. */
    refusalOf(
        agent: string | undefined,
        sessionID: string,
        id: string | undefined,
    ): string | undefined {
        if (agent === undefined || !HIDDEN.includes(agent)) return undefined;
        const isForHook =
            agent === VERIFIER ? this.isCheck(sessionID) : this.isOwnCall(id);
        return isForHook ? undefined : REFUSAL;
    }

    /** Why a call is refused that starts one of them, or that speaks to a session that checks. */
    async startRefusal(
        tool: string,
        info: ToolInfo | undefined,
        input: unknown,
    ): Promise<string | undefined> {
        const text = JSON.stringify(input) ?? '';
        const isMeant =
            HIDDEN.some((name) => text.includes(name)) ||
            (text.match(/ses_\w+/g) ?? []).some((id) => this.isCheck(id));
        if (!isMeant) return undefined;
        const actions = await actionsOf(this.ctx, tool, info);
        return actions.some((action) => STARTERS.includes(action))
            ? REFUSAL
            : undefined;
    }
}
