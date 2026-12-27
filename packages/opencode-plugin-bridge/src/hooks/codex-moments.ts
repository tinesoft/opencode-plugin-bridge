import path from 'node:path';
import { withoutDots } from '../codex-text.ts';
import { record } from '../files.ts';
import {
    codexResponse,
    fromCodex,
    toCodex,
    type CodexCall,
} from './codex-tools.ts';
import type { Engine, Moment, Outcome, Payload } from './engine.ts';
import { wholeNoteOf, type State } from './state.ts';
import { harmless } from './answers.ts';
import { expanded, Untranslatable, type OwnCall } from './tools.ts';

type About = Omit<Moment, 'sessionID' | 'name'>;

/**
 * Runs the hooks of Codex CLI at the moments of opencode. It only says what they want: what that means there
 * is up to its caller.
 */
export class CodexMoments {
    constructor(
        private readonly engine: Engine,
        private readonly directory: string,
        /** The input of the hooks of one moment. */
        private readonly payload: (
            state: State,
            event: string,
            fields: { codex: object },
        ) => Payload,
        /** The name of the model that a session runs on. */
        private readonly modelOf: (state: State) => Promise<string>,
    ) {}

    private async run(
        state: State,
        name: string,
        fields: object = {},
        about: About = {},
    ): Promise<{ outcomes: Outcome[]; input?: Outcome }> {
        const moment = {
            ...about,
            name,
            sessionID: state.root,
            source: { sessionID: state.id, root: state.root },
        };
        if (!this.engine.matching('codex', moment).length)
            return { outcomes: [] };
        const all =
            name === 'SessionEnd'
                ? fields
                : { model: await this.modelOf(state), ...fields };
        const label = about.subject ? `${name}:${about.subject.name}` : name;
        const note = ({ context }: Outcome) => {
            if (context) state.notes.push(wholeNoteOf(label, context));
        };
        const result = await this.engine.codex(
            moment,
            this.payload(state, name, { codex: all }),
            note,
        );
        result.outcomes.forEach(note);
        return result;
    }

    /** What the hooks are told of a call. */
    private fieldsOf(call: OwnCall, { name, input }: CodexCall): object {
        const { workdir } = record(call.input);
        return {
            tool_name: name,
            tool_input: input,
            ...(call.tool === 'shell' && typeof workdir === 'string'
                ? { cwd: path.resolve(this.directory, expanded(workdir)) }
                : {}),
        };
    }

    private readonly local = ({ name }: CodexCall) =>
        name === 'apply_patch' ? { tool_target_is_remote: false } : {};

    /** Before a tool call. It throws to refuse the call, and changes its input. */
    async before(state: State, call: OwnCall, id: string): Promise<void> {
        const theirs = toCodex(call);
        const { outcomes, input } = await this.run(
            state,
            'PreToolUse',
            {
                ...this.fieldsOf(call, theirs),
                ...this.local(theirs),
                tool_use_id: id,
            },
            { subject: theirs },
        );
        const refusal = refusalOf(outcomes);
        if (refusal !== undefined) {
            const why = withoutDots(refusal);
            throw new Error(
                ['Bash', 'apply_patch'].includes(theirs.name)
                    ? `Command blocked by PreToolUse hook: ${why}`
                    : `Tool call blocked by PreToolUse hook: ${why}. Tool: ${theirs.name}`,
            );
        }
        if (!input) return;
        try {
            call.input = fromCodex(call, input.input);
        } catch (error) {
            if (!(error instanceof Untranslatable)) throw error;
            throw new Error(error.message, { cause: error });
        }
    }

    /** When the user is about to be asked. Returns why the call is refused, if it is. */
    async permission(state: State, call: OwnCall): Promise<string | undefined> {
        const theirs = toCodex(call);
        const { outcomes } = await this.run(
            state,
            'PermissionRequest',
            this.fieldsOf(call, theirs),
            { subject: theirs },
        );
        return refusalOf(outcomes);
    }

    /** After a tool call that went well. Returns the text to put in place of its result, if there is one. */
    async after(
        state: State,
        call: OwnCall,
        id: string,
        result: Record<string, unknown>,
    ): Promise<string | undefined> {
        const theirs = toCodex(call);
        const { outcomes } = await this.run(
            state,
            'PostToolUse',
            {
                ...this.fieldsOf(call, theirs),
                ...this.local(theirs),
                tool_use_id: id,
                tool_response: codexResponse(call, result),
            },
            { subject: theirs },
        );
        const texts = outcomes.flatMap(({ block }) => block ?? []);
        return texts.length ? harmless(texts.join('\n\n')) : undefined;
    }

    /**
     * The start of a session, or of a subagent's. As in Codex CLI, its hooks run once, whatever they say. Returns
     * why nothing may start, if a hook says so.
     */
    begin(
        state: State,
        sourceOf: () => Promise<string>,
    ): Promise<string | undefined> {
        if (!state.begun) {
            const run = async () => {
                if (state.parent)
                    return this.stopping(
                        state,
                        'SubagentStart',
                        {},
                        state.agent ?? '',
                    );
                const source = await sourceOf();
                return this.stopping(state, 'SessionStart', { source }, source);
            };
            const begun = run();
            state.begun = begun;
            begun.then(
                // Only who waits for it now is refused: the next prompt goes on.
                () => (state.begun = Promise.resolve(undefined)),
                // It is tried again the next time.
                () => delete state.begun,
            );
        }
        return state.begun;
    }

    /** Before a prompt of the user, or the task of a subagent. Returns why it is refused, if it is. */
    prompt(state: State, prompt: string): Promise<string | undefined> {
        return this.stopping(state, 'UserPromptSubmit', { prompt });
    }

    /** Before and after a compaction, and when the session goes on after it. */
    compact(
        state: State,
        name: 'PreCompact' | 'PostCompact',
        trigger: string,
    ): Promise<string | undefined> {
        return this.stopping(state, name, { trigger }, trigger);
    }
    restart(state: State): Promise<string | undefined> {
        const source = 'compact';
        return this.stopping(state, 'SessionStart', { source }, source);
    }

    /** For a moment at which a hook can only stop what comes. */
    private async stopping(
        state: State,
        event: string,
        fields: object,
        subject?: string,
    ): Promise<string | undefined> {
        const { outcomes } = await this.run(
            state,
            event,
            fields,
            subject === undefined ? {} : { subject: { name: subject } },
        );
        const found = outcomes.find(
            ({ block, end }) => block !== undefined || end !== undefined,
        );
        return found && (found.block ?? found.end ?? '');
    }

    /** When the model has finished. Returns what it has to go on with, if anything. */
    async stop(state: State, answer: string): Promise<string | undefined> {
        const { parent, agent = '', isContinuing } = state;
        const name = parent ? 'SubagentStop' : 'Stop';
        const { outcomes } = await this.run(
            state,
            name,
            {
                stop_hook_active: isContinuing,
                last_assistant_message: answer || null,
                ...(parent ? { agent_transcript_path: null } : {}),
            },
            parent ? { subject: { name: agent } } : {},
        );
        if (outcomes.some(({ end }) => end !== undefined)) return undefined;
        const texts = outcomes.flatMap(({ block, hook }) =>
            block === undefined
                ? []
                : [
                      `<hook_prompt hook_run_id="${escaped(hook.approval?.key ?? name)}">${escaped(block)}</hook_prompt>`,
                  ],
        );
        return texts.length ? texts.join('\n') : undefined;
    }

    async interrupted(state: State): Promise<void> {
        await this.run(state, 'Interrupt');
    }

    async end(state: State, signal?: AbortSignal): Promise<void> {
        const reason = 'other';
        await this.run(
            state,
            'SessionEnd',
            { reason },
            { subject: { name: reason }, ...(signal ? { signal } : {}) },
        );
    }
}

/** The first refusal, in the order of the hooks. */
const refusalOf = (outcomes: Outcome[]) =>
    outcomes.find(({ block }) => block !== undefined)?.block;

const escaped = (text: string) =>
    text
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;');
