import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type { Plugin } from '@opencode/plugin';
import type { PermissionHooks } from '@opencode/plugin/promise/permission';
import type { SessionHooks } from '@opencode/plugin/promise/session';
import type { ToolHooks } from '@opencode/plugin/promise/tool';
import { isFile, readText, record } from '../files.ts';
import { isRecord } from '../frontmatter.ts';
import { calledTool } from '../called.ts';
import { ownServer, toolPrefix } from '../mcp.ts';
import type { BridgedPlugin, HookDef } from '../types.ts';
import { forModel } from './answers.ts';
import { Engine, type Moment, type Outcome, type Payload } from './engine.ts';
import {
    ANSWER,
    Judge,
    OWN_PROVIDER,
    MAX_STEPS,
    VERIFIER_SYSTEM,
    type ModelRef,
} from './judge.ts';
import { CALLER, HiddenAgents, VERIFIER } from './hidden.ts';
import { ToolCalls } from './mcp-tool.ts';
import {
    agentName,
    copilotAgentName,
    expanded,
    textIn,
    toResponse,
    toTheirs,
    Untranslatable,
    withInput,
    type Original,
    type OwnCall,
    type RemoteServer,
    type TheirCall,
} from './tools.ts';
import { lastAnswer, Transcripts, type Messages } from './transcripts.ts';

type Context = Plugin.Context;
type Before = ToolHooks['execute.before'];
type After = ToolHooks['execute.after'];
type Evaluation = PermissionHooks['evaluate'];

/** The permission with which the bridge asks the user for a hook. */
export const ASK = 'opencode-plugin-bridge:hook';

/** Claude Code ends the turn when hooks have made it go on this often in a row. */
const MAX_CONTINUED = 8;
/** What Claude Code gives all hooks together when a session ends. */
const END_MS = 1500;
const IDLE_MS = 60_000;
const RETRY_MS = 1000;
const MAX_SUMMARY = 500;

interface Running {
    call: OwnCall;
    /** The files that it changes, as they were. */
    files: Map<string, Original>;
    startedAt: number;
}

/** What the bridge remembers of a session while opencode runs. */
interface State {
    id: string;
    /** For a subagent's: the session that started it, and the one that all of it belongs to. */
    parent?: string;
    root: string;
    agent?: string;
    /** It checks another session for an `agent` hook. */
    isVerifier?: boolean;
    model?: ModelRef;
    prompt?: string;
    /** Set once the hooks for its start have run, or do. */
    started?: Promise<void>;
    /** Texts for the model, for its next step. */
    notes: string[];
    /** A hook wants the turn to end, for this reason. */
    ending?: string;
    /** The bridge has ended the turn, not the user. */
    ended?: boolean;
    /** How often hooks have made it go on in a row, and whether they have at all in this turn. */
    continued: number;
    isContinuing: boolean;
    /** Calls since the model's last step, as PostToolBatch gets them. */
    batch: object[];
    running: Map<string, Running>;
    idle?: NodeJS.Timeout;
}

/** The fields of a hook's input that only its event has. */
interface Fields {
    claude?: object;
    /** Copilot CLI's, in both of its spellings. */
    camel?: object;
    pascal?: object;
}

/** Runs the hooks of plugins on the events of opencode. */
export class HookHost {
    private readonly engine: Engine;
    private readonly transcripts: Transcripts;
    private readonly calls: ToolCalls;
    private readonly judge: Judge;
    private readonly hidden: HiddenAgents;
    /** Sessions of `agent` hooks. An event of one can still come when it is gone. */
    private readonly verifiers = new Set<string>();
    private readonly states = new Map<string, Promise<State>>();
    /** Why the user is asked, by call. */
    private readonly reasons = new Map<string, string>();
    /** Sessions that the user has told to compact. */
    private readonly compacting = new Set<string>();
    private readonly stopping = new AbortController();

    constructor(
        private readonly ctx: Context,
        private readonly plugins: () => BridgedPlugin[],
        /** Whether an agent has limits, also when its plugin is off. */
        isLimited: (agent: string) => boolean,
    ) {
        const { directory } = ctx.location;
        this.transcripts = new Transcripts(directory);
        this.calls = new ToolCalls(
            ctx,
            plugins,
            isLimited,
            () => this.hidden.userRules,
            () => this.hidden.close(),
        );
        this.hidden = new HiddenAgents(
            ctx,
            plugins,
            (id) => this.verifiers.has(id),
            (id) => this.calls.has(id),
        );
        this.engine = new Engine(plugins, directory, process.env, warn, {
            mcp_tool: this.calls.run,
            prompt: (...run) => this.judge.prompt(...run),
            agent: (...run) => this.judge.agent(...run),
        });
        this.judge = new Judge(ctx, {
            ready: () => this.hidden.close(),
            modelOf: (id) => this.modelOf(id),
            messages: (id) => this.messages(id),
            permissionsOf: async (id) => {
                const { permissions = [] } = await ctx.session.get({
                    sessionID: id as never,
                });
                const agent = await this.agentOf(id);
                return [...(agent?.permissions ?? []), ...permissions];
            },
            adopt: (id, origin) => this.adopt(id, origin),
            isVerifier: (id) => this.verifiers.has(id),
        });
    }

    private get directory(): string {
        return this.ctx.location.directory;
    }

    async register(): Promise<void> {
        const { ctx } = this;
        await this.judge.register();
        await this.hidden.register(VERIFIER_SYSTEM, MAX_STEPS);
        await ctx.session.hook('context', () => this.hidden.close());
        await ctx.tool.hook('execute.before', (event) => this.before(event));
        await ctx.tool.hook('execute.after', (event) =>
            this.quietly(() => this.after(event)),
        );
        await ctx.permission.hook('evaluate', (event) => this.evaluate(event));
        await ctx.session.hook('prompt', (event) => this.prompt(event));
        await ctx.session.hook('context', async ({ sessionID, model }) => {
            if (!this.isActive) return;
            (await this.state(sessionID)).model = {
                providerID: model.providerID,
                id: model.id,
            };
        });
        await ctx.session.hook('experimental.step', (event) =>
            this.quietly(() => this.step(event)),
        );
        await ctx.session.hook('experimental.idle', (event) =>
            this.quietly(() => this.idle(event)),
        );
        await ctx.session.hook('compaction', (event) => this.compact(event));
        void this.listen();
    }

    /** Ends the hooks of plugins that are off now. */
    follow(): void {
        this.engine.keepOnly(this.plugins());
    }

    async stop(): Promise<void> {
        this.stopping.abort();
        const signal = AbortSignal.timeout(END_MS);
        const states = await Promise.all(
            [...this.states.values()].map((state) =>
                state.catch(() => undefined),
            ),
        );
        await Promise.all(
            states.map((state) => state && this.end(state, signal)),
        );
        this.engine.stop();
        this.transcripts.remove();
    }

    /** Whether any hook could run at all. Nothing is asked of opencode otherwise. */
    private get isActive(): boolean {
        return this.plugins().some(({ hooks }) => hooks.length > 0);
    }

    /** A hook must never break what opencode does. */
    private async quietly(run: () => Promise<void>): Promise<void> {
        try {
            if (this.isActive) await run();
        } catch (error) {
            warn(error instanceof Error ? error.message : String(error));
        }
    }

    private state(sessionID: string): Promise<State> {
        const known = this.states.get(sessionID);
        if (known) return known;
        const found = this.lookUp(sessionID);
        this.states.set(sessionID, found);
        found.catch(() => this.states.delete(sessionID));
        return found;
    }

    private async lookUp(sessionID: string): Promise<State> {
        const get = (id: string) =>
            this.ctx.session.get({ sessionID: id as never });
        const { parentID, agent } = await get(sessionID);
        let root = parentID as string | undefined;
        for (let up = root; up; up = (await get(up)).parentID) root = up;
        return {
            id: sessionID,
            ...(parentID ? { parent: parentID } : {}),
            root: root ?? sessionID,
            ...(agent ? { agent } : {}),
            notes: [],
            continued: 0,
            isContinuing: false,
            batch: [],
            running: new Map(),
        };
    }

    private async adopt(sessionID: string, origin: string): Promise<void> {
        this.verifiers.add(sessionID);
        const { root } = await this.state(origin);
        const state: State = {
            id: sessionID,
            parent: origin,
            root,
            agent: VERIFIER,
            isVerifier: true,
            // It has no start or end of its own for hooks.
            started: Promise.resolve(),
            notes: [],
            continued: 0,
            isContinuing: false,
            batch: [],
            running: new Map(),
        };
        this.states.set(sessionID, Promise.resolve(state));
    }

    /**
     * The model that the user chose for a session: its own, else that of its agent, else their default.
     * One of the last two that isn't there is passed over, as in opencode. Without any, opencode picks one. That only counts once the session runs on it, and not when it is
     * one of opencode's own, which the user may not even know of.
     */
    private async modelOf(sessionID: string): Promise<ModelRef | undefined> {
        const { model } = await this.ctx.session.get({
            sessionID: sessionID as never,
        });
        const { data } = await this.ctx.model.list();
        const isThere = (ref: ModelRef) =>
            data.some(
                ({ providerID, id, enabled }) =>
                    String(providerID) === ref.providerID &&
                    String(id) === ref.id &&
                    enabled,
            );
        // opencode doesn't run the session on another one either.
        if (model && !isThere(refOf(model)))
            throw new Error('the model of the session is not there');
        if (model) return refOf(model);
        for (const find of [
            async () => (await this.agentOf(sessionID))?.model,
            () => this.defaultModel(),
        ]) {
            const chosen = await find();
            if (chosen && isThere(refOf(chosen))) return refOf(chosen);
        }
        const last = (await this.messages(sessionID)).findLast(
            (message) => message.type === 'assistant',
        );
        return last && String(last.model.providerID) !== OWN_PROVIDER
            ? refOf(last.model)
            : undefined;
    }

    /**
     * The user's default model, if they have set one: `ctx.model.default()` gives one of opencode's
     * otherwise. A transform that is there from the start runs before opencode has read their choice.
     */
    private async defaultModel(): Promise<ModelRef | undefined> {
        let found: ModelRef | undefined;
        const look = await this.ctx.model.transform((editor) => {
            const { providerID, modelID } = editor.default.get() ?? {};
            found = providerID && modelID ? { providerID, id: modelID } : found;
        });
        await look.dispose();
        return found;
    }

    /** The agent that a session runs with. */
    private async agentOf(sessionID: string) {
        const { agent } = await this.ctx.session.get({
            sessionID: sessionID as never,
        });
        const { data } = await this.ctx.agent.list();
        // opencode lists its default first.
        return agent === undefined
            ? data[0]
            : data.find(({ id }) => id === agent);
    }

    /** For a session that checks another one: the agent of that. */
    async checkedAgent(sessionID: string): Promise<string | undefined> {
        if (!this.verifiers.has(sessionID)) return undefined;
        const { parent } = await this.state(sessionID);
        return parent === undefined
            ? undefined
            : (await this.agentOf(parent))?.id;
    }

    private messages(sessionID: string): Promise<Messages> {
        return this.ctx.session.context({ sessionID: sessionID as never });
    }

    /** The input of the hooks of one moment. It is only put together when there is a hook. */
    private payload(state: State, event: string, fields: Fields): Payload {
        const {
            id,
            parent,
            root,
            agent = '',
            model,
            prompt,
            isVerifier,
        } = state;
        const now = new Date();
        const cwd = this.directory;
        let transcript: Promise<string> | undefined;
        const write = async () => {
            try {
                return await this.transcripts.write(
                    root,
                    await this.messages(root),
                );
            } catch (error) {
                // A hook that guards something doesn't need it.
                warn(`no transcript for hooks: ${String(error)}`);
                return '';
            }
        };
        return async ({ format, event: spelt }: HookDef) => {
            if (format === 'claude') {
                transcript ??= write();
                return {
                    session_id: root,
                    transcript_path: await transcript,
                    cwd,
                    hook_event_name: event,
                    ...(prompt ? { prompt_id: prompt } : {}),
                    permission_mode: 'default',
                    ...(model ? { model: model.id } : {}),
                    ...(isVerifier
                        ? { agent_id: `hook-agent-${id}` }
                        : parent
                          ? { agent_id: id, agent_type: agentName(agent) }
                          : {}),
                    ...fields.claude,
                };
            }
            const type = copilotAgentName(agent);
            // The start and end of a subagent are events of the session above it.
            const isAbout =
                event === 'SubagentStart' || event === 'SubagentStop';
            const session = isAbout ? (parent ?? id) : id;
            // Copilot CLI speaks to these as to those in its own spelling.
            const isOld = [
                'PermissionRequest',
                'SubagentStart',
                'Notification',
            ];
            if (format === 'camel' || isOld.includes(event))
                return {
                    sessionId: session,
                    timestamp: now.getTime(),
                    cwd,
                    ...(parent && format === 'camel'
                        ? {
                              agentId: id,
                              agentType: type,
                              parentAgentId: parent,
                          }
                        : {}),
                    ...(parent && format === 'pascal'
                        ? {
                              agent_id: id,
                              agent_type: type,
                              parent_agent_id: parent,
                          }
                        : {}),
                    ...fields.camel,
                };
            return {
                hook_event_name: spelt,
                session_id: session,
                timestamp: now.toISOString(),
                cwd,
                ...(parent
                    ? {
                          agent_id: id,
                          agent_type: type,
                          parent_agent_id: parent,
                      }
                    : {}),
                ...(fields.pascal ?? fields.camel),
            };
        };
    }

    /** What a hook that went on by itself wants in the end. */
    private readonly later =
        (state: State, name: string) =>
        ({ hook, context, block }: Outcome): void => {
            if (context) state.notes.push(noteOf(name, context));
            if (hook.handler.asyncRewake !== true || block === undefined)
                return;
            // Each of these is a new turn, which can start such a hook again.
            if (this.isTooOften(state)) return;
            state.continued++;
            void this.ctx.session
                .synthetic({
                    sessionID: state.id as never,
                    text: reminder(`${name} hook feedback:\n${block}`),
                })
                .catch(() => undefined);
        };

    private async claude(
        state: State,
        moment: Omit<Moment, 'sessionID'>,
        fields: object = {},
    ): Promise<Outcome[]> {
        const { name, subject } = moment;
        const about = subject ? `${name}:${subject.name}` : name;
        const outcomes = await this.engine.claude(
            {
                ...moment,
                sessionID: state.root,
                source: { sessionID: state.id, root: state.root },
                ...(state.isVerifier ? { without: ['agent'] } : {}),
            },
            this.payload(state, name, { claude: fields }),
            this.later(state, about),
        );
        // What a hook says at the end makes the model go on: `idle` sends that.
        for (const { context } of outcomes)
            if (context && name !== 'Stop' && name !== 'SubagentStop')
                state.notes.push(noteOf(about, context));
        const end = outcomes.find((outcome) => outcome.end !== undefined);
        if (end) state.ending = end.end;
        return outcomes;
    }

    private async copilot(
        state: State,
        moment: Omit<Moment, 'sessionID'>,
        fields: Omit<Fields, 'claude'> = {},
    ): Promise<Outcome[]> {
        const outcomes: Outcome[] = [];
        await this.engine.copilot(
            () => ({ ...moment, sessionID: state.id }),
            this.payload(state, moment.name, fields),
            (outcome) => Boolean(outcomes.push(outcome)),
        );
        return outcomes;
    }

    /** Which server of the user's or of a plugin a tool is from. */
    private async remote({
        tool,
        info,
    }: Pick<Before, 'tool' | 'info'>): Promise<OwnCall['remote']> {
        const { name, options } =
            (await calledTool(this.ctx, tool, info)) ?? {};
        const namespace = options?.namespace;
        if (!name || namespace === undefined) return undefined;
        const { data } = await this.ctx.mcp.list();
        const server = data.find(
            (item) => toolPrefix(item.name) === namespace,
        )?.name;
        if (server === undefined) return undefined;
        const isOwner = ({ mcpServers }: BridgedPlugin) =>
            mcpServers.some(({ id }) => id === server);
        const plugins = this.plugins();
        const owner = plugins.find(isOwner);
        const names: RemoteServer[] = [
            ...(owner ? [owner] : []),
            ...plugins.filter((plugin) => plugin !== owner),
        ].flatMap((plugin) => {
            const own = ownServer(plugin, server);
            return own === undefined
                ? []
                : [{ server: own, plugin: plugin.name }];
        });
        if (!owner) names.push({ server });
        const [first = { server }, ...also] = names;
        return { ...first, tool: name, ...(also.length ? { also } : {}) };
    }

    /** Before a tool call. It throws to refuse the call, and opencode then judges the input it leaves. */
    private async before(event: Before): Promise<void> {
        const refusal =
            this.hidden.refusalOf(event.agent, event.sessionID, event.id) ??
            (await this.hidden.startRefusal(
                event.tool,
                event.info,
                event.input,
            ));
        if (refusal) throw new Error(refusal);
        // An answer to a hook is nothing for hooks.
        if (!this.isActive || event.tool === ANSWER) return;
        const { sessionID, id, codemode } = event;
        const state = await this.state(sessionID);
        state.agent = event.agent;
        state.continued = 0;
        const remote = await this.remote(event);
        const call: OwnCall = {
            tool: event.tool,
            input: event.input,
            ...(remote ? { remote } : {}),
        };
        const asks = [
            ...(await this.beforeClaude(state, call, id)),
            ...(await this.beforeCopilot(state, call, id)),
        ];
        if (codemode && remote) await this.beforeRemote(state, call, id);
        if (call.input !== event.input) event.input = call.input;
        if (asks.length) await this.ask(event, call, asks);
        const files = originalsOf(call, this.directory);
        state.running.set(id, { call, files, startedAt: Date.now() });
    }

    private async beforeClaude(
        state: State,
        call: OwnCall,
        id: string,
    ): Promise<string[]> {
        const name = 'PreToolUse';
        const asks: string[] = [];
        const read = () => toTheirs(call, 'claude', this.directory);
        let parts = read();
        if (!parts) {
            if (this.mayCheckFiles(state, name)) throw new Error(UNREADABLE);
            return [];
        }
        for (let index = 0; index < parts.length; index++) {
            const part = parts[index];
            if (!part) break;
            const outcomes = await this.claude(
                state,
                { name, subject: part, call: part },
                {
                    tool_name: part.name,
                    tool_input: part.input,
                    tool_use_id: id,
                },
            );
            const refusal = outcomes.findLast(
                ({ block }) => block !== undefined,
            );
            if (refusal)
                throw new Error(
                    `${name}:${part.name} hook error: ${refusal.block}`,
                );
            asks.push(...outcomes.flatMap(({ ask }) => ask ?? []));
            const change = outcomes.findLast(
                ({ input }) => input !== undefined,
            );
            if (!change) continue;
            this.change(call, 'claude', index, change);
            const changed: TheirCall[] | undefined = read();
            if (changed?.length !== parts.length)
                throw new Error(unusable(change, 'its change removes a part'));
            parts = changed;
        }
        return asks;
    }

    /** Whether a hook could be about a change of a file that can't be read. */
    private mayCheckFiles(state: State, name: string): boolean {
        return ['Edit', 'Write'].some(
            (tool) =>
                this.engine.matching('claude', {
                    name,
                    // Any rule could be about what can't be read.
                    ignoresRules: true,
                    sessionID: state.id,
                    subject: { name: tool },
                }).length,
        );
    }

    private async beforeCopilot(
        state: State,
        call: OwnCall,
        id: string,
    ): Promise<string[]> {
        const name = 'PreToolUse';
        const asks: string[] = [];
        const theirs = () => {
            const [part] = toTheirs(call, 'pascal', this.directory) ?? [];
            return part ?? { name: call.tool, input: call.input };
        };
        let refusal: string | undefined;
        await this.engine.copilot(
            () => ({ name, sessionID: state.id, subject: theirs() }),
            (hook) => {
                const { name: tool, alias = tool, input } = theirs();
                return this.payload(state, name, {
                    camel: { toolCallId: id, toolName: alias, toolArgs: input },
                    pascal: {
                        tool_use_id: id,
                        tool_name: tool,
                        tool_input: input,
                    },
                })(hook);
            },
            (outcome) => {
                refusal = outcome.block;
                if (refusal !== undefined) return false;
                const { context, ask, input } = outcome;
                if (context)
                    state.notes.push(
                        `Additional context from preToolUse hook:\n${forModel(context)}`,
                    );
                if (ask !== undefined) asks.push(ask);
                if (input !== undefined)
                    this.change(call, 'pascal', 0, outcome);
                return true;
            },
        );
        if (refusal !== undefined) throw new Error(refusal);
        return asks;
    }

    /** Copilot CLI tells these hooks of the call, and ignores what they say. */
    private async beforeRemote(
        state: State,
        { remote, input }: OwnCall,
        id: string,
    ): Promise<void> {
        const camel = {
            toolCallId: id,
            serverName: remote?.server,
            toolName: remote?.tool,
            arguments: input,
        };
        // It has no other form for this event.
        await this.copilot(state, { name: 'PreMcpToolCall' }, { camel });
    }

    private change(
        call: OwnCall,
        format: HookDef['format'],
        index: number,
        outcome: Outcome,
    ): void {
        try {
            call.input = withInput(
                call,
                format,
                this.directory,
                index,
                outcome.input,
            );
        } catch (error) {
            if (!(error instanceof Untranslatable)) throw error;
            throw new Error(unusable(outcome, error.message), { cause: error });
        }
    }

    /** Asks the user, whatever their rules allow. A refusal throws. */
    private async ask(
        { sessionID, agent, messageID, id }: Before,
        call: OwnCall,
        reasons: string[],
    ): Promise<void> {
        const own = { name: call.tool, input: call.input };
        const parts = toTheirs(call, 'claude', this.directory) ?? [own];
        // A patch of several files is there as a whole.
        const { name, input } = (parts.length === 1 && parts[0]) || own;
        const why =
            [...new Set(reasons.filter(Boolean))].join('\n') ||
            'A hook of a plugin wants you to decide.';
        const what = parts.map(
            (part) => `${part.name}: ${summary(part.input)}`,
        );
        this.reasons.set(id, [why, ...what].join('\n\n'));
        try {
            await this.ctx.permission.assert({
                sessionID,
                agent,
                action: ASK,
                resources: [name],
                // A hook can have changed it since the model asked for it.
                metadata: { tool: name, input: input as never },
                source: { type: 'tool', messageID, id },
            });
        } catch (error) {
            // A rule that denies all denies this too, and then no hook can give a reason.
            const { message } = error as Error;
            if (message !== `Permission denied: ${ASK}`) throw error;
            throw new Error(
                `A hook wants the user to decide, but a rule of theirs denies "${ASK}". ${this.reasons.get(id)}`,
                { cause: error },
            );
        } finally {
            this.reasons.delete(id);
        }
    }

    /** What a hook may do here is refuse. The user's own `ask` and `deny` stay as they are. */
    private async evaluate(event: Evaluation): Promise<void> {
        const { action, resources, source, effect, sessionID } = event;
        const id = source?.type === 'tool' ? source.id : undefined;
        const agent =
            event.agent ?? (await this.ctx.session.get({ sessionID })).agent;
        const why =
            this.hidden.refusalOf(agent, sessionID, id) ??
            (await this.hidden.startRefusal(action, undefined, resources));
        if (why) {
            event.effect = 'deny';
            event.message = why;
            return;
        }
        // A hook's own call starts no hooks.
        const ruled = this.calls.effectOf(id, effect, action, resources);
        if (ruled) {
            // What the agent of the bridge asks is not the user's rule. Any other can only get stricter.
            if (agent === CALLER || effect === 'allow' || ruled === 'deny')
                event.effect = ruled;
            return;
        }
        // Nobody sees the session of a hook, so nobody could answer.
        const isUnseen = this.verifiers.has(sessionID);
        const refuseUnseen = () => {
            event.effect = 'deny';
            event.message = 'This needs the approval of the user.';
        };
        if (isUnseen && (effect === 'ask' || action === ASK))
            return refuseUnseen();
        if (action === ASK) {
            const reason = id === undefined ? undefined : this.reasons.get(id);
            if (reason) event.message = reason;
            if (effect !== 'deny') event.effect = 'ask';
            return;
        }
        if (effect === 'deny' || !this.isActive) return;
        const state = await this.state(sessionID);
        if (action === 'edit' && id !== undefined)
            this.keepDiffs(state.running.get(id), event);
        const call = await this.callOf(state, id, event);
        if (action === 'webfetch' && id !== undefined)
            await this.beforeFetch(state, call, id, event);
        // A hook can want the user asked about an address.
        if (isUnseen && event.effect === 'ask') return refuseUnseen();
        if (event.effect !== 'ask') return;
        const parts = toTheirs(call, 'claude', this.directory);
        const name = 'PermissionRequest';
        const refuse = (why: string) => {
            event.effect = 'deny';
            event.message = why;
        };
        if (!parts && this.mayCheckFiles(state, name))
            return refuse(UNREADABLE);
        for (const theirs of parts ?? []) {
            const outcomes = await this.claude(
                state,
                { name, subject: theirs, call: theirs },
                { tool_name: theirs.name, tool_input: theirs.input },
            );
            const refusal = outcomes.findLast(
                ({ block }) => block !== undefined,
            );
            if (refusal?.block !== undefined) return refuse(refusal.block);
        }
        const [own] = toTheirs(call, 'pascal', this.directory) ?? [];
        if (!own) return;
        const outcomes = await this.copilot(
            state,
            { name, subject: own },
            {
                camel: {
                    hookName: 'permissionRequest',
                    toolName: own.alias ?? own.name,
                    toolInput: own.input,
                    permissionSuggestions: [],
                },
            },
        );
        const refusal = outcomes.find(({ block }) => block !== undefined);
        if (refusal)
            refuse(
                `Permission denied by a PermissionRequest hook: ${refusal.block}`,
            );
    }

    /** opencode tells what will change before it does. */
    private keepDiffs(
        running: Running | undefined,
        { metadata }: Evaluation,
    ): void {
        const { files } = record(metadata);
        for (const { file, patch } of Array.isArray(files)
            ? files.map(record)
            : []) {
            const target = path.resolve(this.directory, expanded(String(file)));
            const known = running?.files.get(target);
            if (known && typeof patch === 'string') known.diff = patch;
        }
    }

    /**
     * An address that no hook has seen: code can `fetch` one, and one can lead to another. Its hooks run
     * before the request. They can't change it any more.
     */
    private async beforeFetch(
        state: State,
        call: OwnCall,
        id: string,
        event: Evaluation,
    ): Promise<void> {
        const { url } = record(call.input);
        const isKnown = [...state.running.values()].some(
            ({ call: { tool, input } }) =>
                tool === 'webfetch' && record(input).url === url,
        );
        if (isKnown) return;
        try {
            const asks = [
                ...(await this.beforeClaude(state, call, id)),
                ...(await this.beforeCopilot(state, call, id)),
            ];
            if (record(call.input).url !== url)
                throw new Error(
                    'A hook wants another address, which cannot be put in here. Use the tool webfetch.',
                );
            if (!asks.length) return;
            const why = asks.filter(Boolean).join('\n');
            event.effect = 'ask';
            event.message = why || 'A hook of a plugin wants you to decide.';
        } catch (error) {
            event.effect = 'deny';
            event.message =
                error instanceof Error ? error.message : String(error);
        }
    }

    /** The call that a permission is asked for. In code, opencode gives the id of the code. */
    private async callOf(
        { running }: State,
        id: string | undefined,
        { action, resources, metadata }: Evaluation,
    ): Promise<OwnCall> {
        const outer = id === undefined ? undefined : running.get(id)?.call;
        const { url, input } = record(metadata);
        if (action === 'webfetch' && typeof url === 'string')
            return {
                tool: action,
                input: {
                    ...(outer?.tool === action ? record(outer.input) : {}),
                    url,
                },
            };
        // Several calls of one tool can run at once, so only this tells which it is.
        const isRemote = input !== undefined && outer?.tool !== action;
        const remote = isRemote
            ? (outer?.remote ??
              (await this.remote({ tool: action, info: undefined })))
            : undefined;
        if (remote) return { tool: action, input, remote };
        return outer ?? { tool: action, input: { resources: [...resources] } };
    }

    /** After a tool call. It changes what the model gets, and never fails the call. */
    private async after(event: After): Promise<void> {
        const { sessionID, id } = event;
        if (event.tool === ANSWER) return;
        const state = await this.state(sessionID);
        const running = state.running.get(id);
        state.running.delete(id);
        // It never ran: opencode or the user refused it, or its input was wrong.
        if (event.status === 'error' && !didRun(event.error)) return;
        const remote = running?.call.remote ?? (await this.remote(event));
        const call: OwnCall = {
            tool: event.tool,
            input: event.input,
            ...(remote ? { remote } : {}),
        };
        const duration = Date.now() - (running?.startedAt ?? Date.now());
        await this.afterClaude(state, event, call, duration, running?.files);
        await this.afterCopilot(state, event, call);
    }

    private async afterClaude(
        state: State,
        event: After,
        call: OwnCall,
        duration_ms: number,
        files: Running['files'] = new Map(),
    ): Promise<void> {
        const result = event.status === 'completed' ? event.result : undefined;
        const code = record(result?.metadata).exit;
        // For Claude Code, a command that fails is a tool that fails.
        const isFailed =
            event.status === 'error' ||
            (call.tool === 'shell' && typeof code === 'number' && code !== 0);
        const name = isFailed ? 'PostToolUseFailure' : 'PostToolUse';
        const error =
            event.status === 'error'
                ? event.error.message
                : `Exit code ${String(code)}\n${String(record(event.result.output).output ?? textIn(event.result.content))}`.trimEnd();
        const parts = toTheirs(call, 'claude', this.directory) ?? [];
        const fileOf = ({ input }: TheirCall) =>
            String(record(input).file_path);
        for (const part of parts) {
            const file = fileOf(part);
            const before = files.get(file);
            // The diff is of the whole file, so it isn't that of one change among several.
            const isOnly = parts.filter((it) => fileOf(it) === file).length < 2;
            const original = before && !isOnly ? { text: before.text } : before;
            const response = isFailed
                ? error
                : toResponse(
                      part.name,
                      record(part.input),
                      record(result),
                      original,
                  );
            const { old_string, new_string } = record(part.input);
            if (!isOnly && before?.text !== undefined)
                files.set(file, {
                    text: before.text.replace(String(old_string), () =>
                        String(new_string),
                    ),
                });
            const common = {
                tool_name: part.name,
                tool_input: part.input,
                tool_use_id: event.id,
            };
            state.batch.push({ ...common, tool_response: response });
            const outcomes = await this.claude(
                state,
                { name, subject: part, call: part },
                {
                    ...common,
                    ...(isFailed
                        ? { error, is_interrupt: false }
                        : { tool_response: response }),
                    duration_ms,
                },
            );
            for (const { block, label } of outcomes)
                if (block !== undefined)
                    state.notes.push(
                        reminder(
                            `${name}:${part.name} hook blocking error from command: "${label}": ${forModel(block)}`,
                        ),
                    );
            const instead = outcomes.findLast(
                (item) => item.instead !== undefined,
            );
            const text = fromResponse(part.name, instead?.instead);
            if (text !== undefined) replace(event, text);
        }
    }

    private async afterCopilot(
        state: State,
        event: After,
        call: OwnCall,
    ): Promise<void> {
        const [part] = toTheirs(call, 'pascal', this.directory) ?? [];
        if (!part) return;
        const { name: tool, alias = tool, input } = part;
        const isFailed = event.status === 'error';
        const camel = {
            toolCallId: event.id,
            toolName: alias,
            toolArgs: input,
        };
        const pascal = {
            tool_use_id: event.id,
            tool_name: tool,
            tool_input: input,
        };
        const guidance = (outcomes: Outcome[], how: string, hook: string) => {
            const text = outcomes.flatMap(({ context }) =>
                context ? [forModel(context)] : [],
            );
            return text.length
                ? `Tool "${alias}" ${how}. Additional guidance from ${hook} hooks:\n${text.join('\n\n')}`
                : undefined;
        };
        if (isFailed) {
            const error = event.error.message;
            const outcomes = await this.copilot(
                state,
                { name: 'PostToolUseFailure' },
                { camel: { ...camel, error }, pascal: { ...pascal, error } },
            );
            const note = guidance(outcomes, 'failed', 'postToolUseFailure');
            if (note) state.notes.push(note);
            return;
        }
        const outcomes: Outcome[] = [];
        await this.engine.copilot(
            () => ({ name: 'PostToolUse', sessionID: state.id, subject: part }),
            (hook) => {
                const text = textIn(event.result.content);
                return this.payload(state, 'PostToolUse', {
                    camel: {
                        ...camel,
                        toolResult: {
                            resultType: 'success',
                            textResultForLlm: text,
                        },
                    },
                    pascal: {
                        ...pascal,
                        tool_result: {
                            result_type: 'success',
                            text_result_for_llm: text,
                        },
                    },
                })(hook);
            },
            (outcome) => {
                outcomes.push(outcome);
                const { block, instead } = outcome;
                if (block !== undefined) replace(event, block);
                else if (typeof instead === 'string') replace(event, instead);
                return true;
            },
        );
        const note = guidance(outcomes, 'succeeded', 'postToolUse');
        if (note)
            replace(event, `${textIn(event.result.content)}\n\n${note}`, true);
    }

    /** A prompt of the user, or the task of a subagent. It throws to refuse it. */
    private async prompt(event: SessionHooks['prompt']): Promise<void> {
        if (!this.isActive || this.verifiers.has(event.sessionID)) return;
        const state = await this.state(event.sessionID);
        clearTimeout(state.idle);
        state.prompt = randomUUID();
        state.continued = 0;
        state.isContinuing = false;
        delete state.ending;
        const { text } = event.prompt;
        const name = 'UserPromptSubmit';
        const refuse = (why: string) => {
            delete state.ending;
            // opencode doesn't show the user the reason.
            warn(`a hook refused the prompt: ${why}`);
            throw new Error(`A hook refused the prompt: ${why}`);
        };
        if (!state.parent) await this.start(state, text);
        if (!state.parent) {
            const outcomes = await this.claude(
                state,
                { name },
                { prompt: text },
            );
            const refusal = outcomes.findLast(
                ({ block }) => block !== undefined,
            );
            if (refusal?.block !== undefined) refuse(refusal.block);
            if (state.ending !== undefined) refuse(state.ending);
        }
        for (const outcome of await this.copilot(
            state,
            { name },
            { camel: { prompt: text } },
        )) {
            const { block, context, instead } = outcome;
            if (block !== undefined) refuse(block);
            if (context)
                state.notes.push(
                    `<system_reminder>\n${forModel(context)}\n</system_reminder>`,
                );
            if (typeof instead === 'string') event.prompt.text = instead;
        }
    }

    /** Runs the hooks for the start of a session once: that of the user, or that of a subagent. */
    private start(state: State, prompt?: string): Promise<void> {
        if (!state.started) {
            state.started = state.parent
                ? this.startAgent(state)
                : this.startSession(state, prompt);
            // It is tried again the next time.
            state.started.catch(() => delete state.started);
        }
        return state.started;
    }

    private async startSession(state: State, prompt?: string): Promise<void> {
        const isNew = (await this.messages(state.id)).length === 0;
        await this.announce(state, isNew ? 'startup' : 'resume');
        const source = isNew ? 'new' : 'resume';
        const outcomes = await this.copilot(
            state,
            { name: 'SessionStart' },
            {
                camel: { source, ...(prompt ? { initialPrompt: prompt } : {}) },
                pascal: {
                    source,
                    ...(prompt ? { initial_prompt: prompt } : {}),
                },
            },
        );
        for (const { context } of outcomes)
            if (context) state.notes.push(forModel(context));
    }

    private async announce(state: State, source: string): Promise<void> {
        await this.claude(
            state,
            {
                name: 'SessionStart',
                subject: { name: source },
                // Claude Code's servers aren't there yet when it starts.
                ...(source === 'compact' ? {} : { without: ['mcp_tool'] }),
            },
            { source },
        );
        // It can't refuse to start.
        delete state.ending;
    }

    private async startAgent(state: State): Promise<void> {
        const { id, agent = '' } = state;
        const name = 'SubagentStart';
        const type = agentName(agent);
        await this.claude(
            state,
            { name, subject: { name: type } },
            { agent_id: id, agent_type: type },
        );
        const outcomes = await this.copilot(
            state,
            { name, subject: { name: copilotAgentName(agent) } },
            { camel: { agentName: copilotAgentName(agent) } },
        );
        for (const { context } of outcomes)
            if (context) state.notes.push(forModel(context));
    }

    /** Before the model's next step: the texts that wait for it, or the end of the turn. */
    private async step(
        event: SessionHooks['experimental.step'],
    ): Promise<void> {
        const state = await this.state(event.sessionID);
        clearTimeout(state.idle);
        await this.start(state);
        if (!event.first) await this.batch(state);
        if (state.ending !== undefined && !event.first)
            await this.interrupt(state);
        else
            event.messages.push(
                ...state.notes.splice(0).map((text) => ({ text })),
            );
    }

    private async batch(state: State): Promise<void> {
        const calls = state.batch.splice(0);
        if (!calls.length) return;
        const outcomes = await this.claude(
            state,
            { name: 'PostToolBatch' },
            { tool_calls: calls },
        );
        const refusal = outcomes.findLast(({ block }) => block !== undefined);
        if (refusal?.block !== undefined) state.ending ??= refusal.block;
    }

    private async interrupt(state: State): Promise<void> {
        const { id, ending } = state;
        delete state.ending;
        state.ended = true;
        warn(`a hook ended the turn${ending ? `: ${ending}` : ''}`);
        await this.ctx.session.interrupt({ sessionID: id as never });
    }

    /** When the model has finished. A hook can make it go on. */
    private async idle({
        sessionID,
        background,
    }: SessionHooks['experimental.idle']): Promise<void> {
        if (this.verifiers.has(sessionID)) return;
        const state = await this.state(sessionID);
        // Those of the last step, whose results the model has answered.
        state.batch = [];
        delete state.ending;
        if (this.isTooOften(state)) return;
        const { id, parent, agent = '', isContinuing } = state;
        const name = parent ? 'SubagentStop' : 'Stop';
        const answer = lastAnswer(await this.messages(id));
        const type = agentName(agent);
        const outcomes = await this.claude(
            state,
            { name, ...(parent ? { subject: { name: type } } : {}) },
            {
                stop_hook_active: isContinuing,
                last_assistant_message: answer,
                ...(parent
                    ? { agent_id: id, agent_type: type }
                    : { background_tasks: background, session_crons: [] }),
            },
        );
        const texts = outcomes.flatMap(({ block, context }) => [
            ...(block === undefined
                ? []
                : [`${name} hook feedback:\n${block}`]),
            ...(context ? [`${name} hook additional context: ${context}`] : []),
        ]);
        const isEnding = state.ending !== undefined;
        delete state.ending;
        const stop = { stopReason: 'end_turn', stop_hook_active: isContinuing };
        const others = await this.copilot(
            state,
            { name: 'Stop' },
            {
                camel: stop,
                pascal: {
                    stop_reason: 'end_turn',
                    stop_hook_active: isContinuing,
                },
            },
        );
        if (parent)
            others.push(
                ...(await this.copilot(
                    state,
                    { name },
                    {
                        camel: {
                            ...stop,
                            agentName: copilotAgentName(agent),
                            response: answer,
                        },
                        pascal: {
                            stop_reason: 'end_turn',
                            stop_hook_active: isContinuing,
                            last_assistant_message: answer,
                        },
                    },
                )),
            );
        const reasons = others.flatMap(({ block }) => block ?? []);
        if ((isEnding || !texts.length) && !reasons.length) {
            if (!parent) this.whenIdle(state);
            return;
        }
        state.continued++;
        state.isContinuing = true;
        await this.ctx.session.synthetic({
            sessionID,
            text: [
                ...(isEnding
                    ? []
                    : texts.map((text) => reminder(forModel(text)))),
                ...reasons.map(forModel),
            ].join('\n\n'),
        });
    }

    private isTooOften({ continued }: State): boolean {
        if (continued < MAX_CONTINUED) return false;
        warn(`hooks made the model go on ${MAX_CONTINUED} times in a row`);
        return true;
    }

    private whenIdle(state: State): void {
        clearTimeout(state.idle);
        state.idle = setTimeout(() => {
            void this.quietly(() =>
                this.notify(
                    state,
                    'idle_prompt',
                    'opencode is waiting for your input',
                ),
            );
        }, IDLE_MS).unref();
    }

    private async notify(
        state: State,
        type: string,
        message: string,
    ): Promise<void> {
        const name = 'Notification';
        const subject = { name: type };
        await this.claude(
            state,
            { name, subject },
            { message, notification_type: type },
        );
        // They only watch.
        delete state.ending;
        // Copilot CLI's name for an agent that waits.
        const own = type === 'idle_prompt' ? 'agent_idle' : type;
        await this.copilot(
            state,
            { name, subject: { name: own } },
            {
                camel: {
                    message,
                    hook_event_name: name,
                    notification_type: own,
                },
            },
        );
    }

    /** It throws to stop the compaction. */
    private async compact(event: SessionHooks['compaction']): Promise<void> {
        if (!this.isActive || this.verifiers.has(event.sessionID)) return;
        // The event that tells who wants it can still be on its way.
        await wait(50);
        const state = await this.state(event.sessionID);
        const trigger = this.compacting.delete(state.id) ? 'manual' : 'auto';
        const name = 'PreCompact';
        const kept = state.notes.length;
        const outcomes = await this.claude(
            state,
            { name, subject: { name: trigger } },
            { trigger, custom_instructions: '' },
        );
        delete state.ending;
        // What they print is for the summary, not for the model's next step.
        state.notes.splice(kept);
        const refusal = outcomes.findLast(({ block }) => block !== undefined);
        if (refusal?.block !== undefined)
            throw new Error(`A hook stopped the compaction: ${refusal.block}`);
        const instructions = outcomes.flatMap(({ context }) => context ?? []);
        if (instructions.length)
            event.system.push({
                type: 'text',
                text: `Additional instructions for the summary:\n${instructions.map(forModel).join('\n\n')}`,
            });
        await this.copilot(
            state,
            { name, subject: { name: trigger } },
            { camel: { trigger, customInstructions: '' } },
        );
    }

    private async end(state: State, signal?: AbortSignal): Promise<void> {
        clearTimeout(state.idle);
        if (state.parent || !state.started) return;
        const name = 'SessionEnd';
        await this.claude(
            state,
            {
                name,
                subject: { name: 'other' },
                signal: signal ?? AbortSignal.timeout(END_MS),
            },
            { reason: 'other' },
        );
        await this.copilot(
            state,
            { name, ...(signal ? { signal } : {}) },
            { camel: { reason: 'complete' } },
        );
    }

    /** Follows what opencode only tells of. */
    private async listen(): Promise<void> {
        const { signal } = this.stopping;
        const types = [
            'form.created',
            'permission.asked',
            'session.compaction.ended',
            'session.deleted',
            'session.execution.failed',
            'session.execution.interrupted',
            'session.inbox.enqueued',
        ] as const;
        while (!signal.aborted) {
            try {
                for await (const { type, ...rest } of this.ctx.event.subscribe({
                    types,
                    signal,
                })) {
                    const data = record((rest as { data?: unknown }).data);
                    // Not one after the other: a hook can take its time.
                    void this.quietly(() => this.told(type, data));
                }
            } catch (error) {
                if (!signal.aborted) warn(`events failed: ${String(error)}`);
            }
            // The stream failed or ended.
            await wait(RETRY_MS, undefined, { signal, ref: false }).catch(
                () => undefined,
            );
        }
    }

    private async told(
        type: string,
        data: Record<string, unknown>,
    ): Promise<void> {
        const form = record(data.form);
        const id = String(data.sessionID ?? form.sessionID);
        if (this.verifiers.has(id)) {
            if (type === 'session.deleted') this.states.delete(id);
            return;
        }
        if (type === 'session.inbox.enqueued') {
            if (record(data.item).type === 'compaction')
                this.compacting.add(id);
            return;
        }
        if (type === 'session.deleted') {
            const state = await this.states.get(id);
            this.states.delete(id);
            if (state) await this.end(state);
            return;
        }
        const state = await this.state(id);
        const error = record(data.error);
        const message = String(error.message ?? '');
        switch (type) {
            case 'form.created':
                return this.notify(
                    state,
                    'elicitation_dialog',
                    String(form.title ?? 'opencode has a question'),
                );
            case 'permission.asked':
                return this.notify(
                    state,
                    'permission_prompt',
                    `opencode needs your permission to use ${String(data.action)}`,
                );
            case 'session.compaction.ended': {
                const trigger = data.reason === 'manual' ? 'manual' : 'auto';
                await this.claude(
                    state,
                    { name: 'PostCompact', subject: { name: trigger } },
                    {
                        trigger,
                        compact_summary: String(
                            data.summary ?? data.text ?? '',
                        ),
                    },
                );
                delete state.ending;
                if (!state.parent) await this.announce(state, 'compact');
                return;
            }
            case 'session.execution.failed':
                await this.claude(
                    state,
                    {
                        name: 'StopFailure',
                        subject: { name: String(error.type) },
                    },
                    {
                        error: String(error.type ?? 'unknown'),
                        error_details: message,
                        last_assistant_message: lastAnswer(
                            await this.messages(id),
                        ),
                    },
                );
                delete state.ending;
                await this.copilot(
                    state,
                    { name: 'ErrorOccurred' },
                    {
                        camel: {
                            error: { message, name: String(error.type) },
                            errorContext: 'model_call',
                            recoverable: false,
                        },
                    },
                );
                return;
            case 'session.execution.interrupted':
                // By a hook, so not by the user.
                if (state.ended) {
                    state.ended = false;
                    return;
                }
                await this.claude(
                    state,
                    { name: 'Interrupt' },
                    { source: 'user', reason: 'interrupted' },
                );
                delete state.ending;
        }
    }
}

const warn = (text: string) => console.warn(`opencode-plugin-bridge: ${text}`);

const reminder = (text: string) =>
    `<system-reminder>\n${text}\n</system-reminder>`;

const noteOf = (name: string, context: string) =>
    reminder(`${name} hook additional context: ${forModel(context)}`);

const unusable = ({ hook, owner }: Outcome, why: string) =>
    `The ${hook.event} hook of ${owner.key} changed the input, but ${why}.`;

const UNREADABLE =
    'This patch cannot be read, so the hooks that check changes to files cannot run. Write it in the plain format.';

/** The files that a call changes, as they are before it. */
function originalsOf(call: OwnCall, directory: string): Map<string, Original> {
    const originals = new Map<string, Original>();
    if (!['write', 'edit', 'patch'].includes(call.tool) || call.remote)
        return originals;
    for (const { input } of toTheirs(call, 'claude', directory) ?? []) {
        const file = String(record(input).file_path);
        if (isFile(file)) originals.set(file, { text: readText(file) });
    }
    return originals;
}

/** The input of a call, to read before one agrees to it. A command is there in full: its end counts too. */
function summary(input: unknown): string {
    const { command } = record(input);
    if (typeof command === 'string') return command;
    const text = JSON.stringify(input) ?? '';
    return text.length > MAX_SUMMARY ? `${text.slice(0, MAX_SUMMARY)}…` : text;
}

const refOf = (model: { providerID: string; id: string }): ModelRef => ({
    providerID: String(model.providerID),
    id: String(model.id),
});

/** False for a call that was refused before it began. */
function didRun({ message, ...rest }: Error): boolean {
    const cause = record((rest as { error?: unknown }).error);
    return (
        !/^Permission\./.test(String(cause._tag)) &&
        !/^Invalid arguments for tool /.test(message)
    );
}

/** The text in a result that a hook of Claude Code gave in the form of the tool's own. */
function fromResponse(name: string, value: unknown): string | undefined {
    if (value === undefined) return undefined;
    if (name.startsWith('mcp__'))
        return typeof value === 'string'
            ? value
            : Array.isArray(value)
              ? textIn(value)
              : undefined;
    const { stdout, stderr, file } = record(value);
    if (name === 'Bash' && typeof stdout === 'string')
        return [stdout, stderr].filter(Boolean).join('\n');
    const content = record(file).content;
    return name === 'Read' && typeof content === 'string' ? content : undefined;
}

/** Puts another text in place of a tool's result, everywhere that the first one is. */
function replace(event: After, text: string, isAddition = false): void {
    if (event.status !== 'completed') return;
    const { result } = event;
    const { output } = result;
    const others =
        isAddition && Array.isArray(result.content)
            ? result.content.filter(({ type }) => type !== 'text')
            : [];
    event.result = {
        ...result,
        content: [{ type: 'text', text }, ...others],
        // In code, this is what the call returns.
        ...(typeof output === 'string'
            ? { output: text }
            : isRecord(output) && typeof output.output === 'string'
              ? { output: { ...output, output: text } }
              : {}),
    } as typeof result;
}
