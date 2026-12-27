import { trimmed } from '../codex-text.ts';
import { isRecord } from '../frontmatter.ts';
import type { HookDef } from '../types.ts';
import type { Answer, Reply } from './answers.ts';

type Fields = Record<string, unknown>;
type Test = (value: unknown) => boolean;

const isText: Test = (value) => typeof value === 'string';
const isSwitch: Test = (value) =>
    value === undefined || typeof value === 'boolean';
const orNone =
    (test: Test): Test =>
    (value) =>
        value === undefined || value === null || test(value);
const oneOf =
    (...values: string[]): Test =>
    (value) =>
        values.some((item) => item === value);
/** An object with these fields only, each of its type. */
const shape =
    (fields: Record<string, Test>): Test =>
    (value) =>
        isRecord(value) &&
        Object.keys(value).every((name) => Object.hasOwn(fields, name)) &&
        Object.entries(fields).every(([name, test]) => test(value[name]));

const anything: Test = () => true;
const EVENTS = oneOf(
    ...['PreToolUse', 'PermissionRequest', 'PostToolUse', 'PreCompact'],
    ...['PostCompact', 'SessionStart', 'UserPromptSubmit', 'SubagentStart'],
    ...['SubagentStop', 'Stop', 'Interrupt'],
);
const COMMON = {
    continue: isSwitch,
    stopReason: orNone(isText),
    suppressOutput: isSwitch,
    systemMessage: orNone(isText),
};
/** The event that it names isn't compared with the hook's. */
const more = (fields: Record<string, Test> = {}) =>
    orNone(
        shape({
            hookEventName: EVENTS,
            additionalContext: orNone(isText),
            ...fields,
        }),
    );
const BLOCK = {
    ...COMMON,
    decision: orNone(oneOf('block')),
    reason: orNone(isText),
};

/** What Codex CLI takes for an answer, by event. Anything else is a failure of the hook. */
const SHAPES: Record<string, Test> = {
    PreToolUse: shape({
        ...BLOCK,
        decision: orNone(oneOf('approve', 'block')),
        hookSpecificOutput: more({
            permissionDecision: orNone(oneOf('allow', 'deny', 'ask')),
            permissionDecisionReason: orNone(isText),
            updatedInput: anything,
        }),
    }),
    PermissionRequest: shape({
        ...COMMON,
        hookSpecificOutput: orNone(
            shape({
                hookEventName: EVENTS,
                decision: orNone(
                    shape({
                        behavior: oneOf('allow', 'deny'),
                        updatedInput: anything,
                        updatedPermissions: anything,
                        message: orNone(isText),
                        interrupt: isSwitch,
                    }),
                ),
            }),
        ),
    }),
    PostToolUse: shape({
        ...BLOCK,
        hookSpecificOutput: more({ updatedMCPToolOutput: anything }),
    }),
    UserPromptSubmit: shape({ ...BLOCK, hookSpecificOutput: more() }),
    SessionStart: shape({ ...COMMON, hookSpecificOutput: more() }),
    SubagentStart: shape({ ...COMMON, hookSpecificOutput: more() }),
    Stop: shape(BLOCK),
    SubagentStop: shape(BLOCK),
    PreCompact: shape(COMMON),
    PostCompact: shape(COMMON),
    Interrupt: shape({ systemMessage: orNone(isText) }),
};

/** Events where the text that a hook prints is meant for the model. */
const TAKES_TEXT = ['SessionStart', 'SubagentStart', 'UserPromptSubmit'];
/** Events where a hook must not print any text but an answer. */
const NEEDS_JSON = ['Stop', 'SubagentStop', 'Interrupt'];
/** Events whose hooks refuse with exit code 2, and what they have to write to stderr then. */
const REFUSES: Record<string, string> = {
    PreToolUse: 'a blocking reason',
    PermissionRequest: 'a denial reason',
    PostToolUse: 'feedback',
    UserPromptSubmit: 'a blocking reason',
    Stop: 'a continuation prompt',
    SubagentStop: 'a continuation prompt',
};
/** What Codex CLI calls the answer of an event in its messages, where that isn't the event's name. */
const LABELS: Record<string, string> = {
    PreToolUse: 'pre-tool-use',
    PostToolUse: 'post-tool-use',
    PermissionRequest: 'permission-request',
    SessionStart: 'session start',
    SubagentStart: 'subagent start',
    UserPromptSubmit: 'user prompt submit',
    Stop: 'stop hook',
    SubagentStop: 'subagent stop hook',
    Interrupt: 'interrupt hook',
    PreCompact: 'PreCompact hook',
    PostCompact: 'PostCompact hook',
};
/** How many characters a token has, for Codex CLI. */
const TOKEN = 4;
export const DEFAULT_LIMIT = 2500;

/** Why an answer counts as a failure. */
class Failed extends Error {}

/**
 * What a hook of Codex CLI wants, given how it ended or what its server sent (docs/adr/0007). Beside a tool
 * call that has run, `block` is the text in place of its result.
 */
export function codexAnswer(
    { moment, handler, approval }: HookDef,
    { error, code = 0, timedOut, stdout = '', stderr = '' }: Reply,
): Answer {
    const isFree = handler.async === true && moment !== 'SessionEnd';
    const failed = (why: string): Answer => ({
        failure: why,
        ...(handler.onFailure === 'block'
            ? {
                  block: `${moment} hook failed. This hook is configured to block continuation on failure.${
                      approval?.wayOut
                          ? ` The bridge refuses the plugin of this hook, so the hook cannot run. ${approval.wayOut}`
                          : ''
                  }`,
              }
            : {}),
    });
    if (timedOut)
        return failed(`hook timed out after ${String(handler.timeout)}s`);
    if (error !== undefined) return failed(error);
    const errors = trimmed(stderr);
    if (code === 2 && REFUSES[moment] && !isFree)
        return errors
            ? { block: errors }
            : failed(
                  `${moment} hook exited with code 2 but did not write ${REFUSES[moment]} to stderr`,
              );
    if (code !== 0)
        return failed(
            (moment.endsWith('Compact') && errors) ||
                `hook exited with code ${code}`,
        );
    const text = trimmed(stdout);
    if (!text || moment === 'SessionEnd') return {};
    const limit = Number(handler.additionalContextLimit ?? DEFAULT_LIMIT);
    try {
        const said = read(moment, text);
        const { context, ...answer } =
            said === undefined
                ? plainText(moment, text, isFree)
                : isFree
                  ? { context: contextOf(said) }
                  : answerOf(moment, said);
        return {
            ...answer,
            ...(context ? { context: cut(context, limit) } : {}),
        };
    } catch (problem) {
        if (!(problem instanceof Failed)) throw problem;
        return failed(problem.message);
    }
}

const cut = (text: string, limit: number) =>
    limit > 0 && text.length > limit * TOKEN
        ? `${text.slice(0, limit * TOKEN)}\n[cut off by the bridge]`
        : text;

/** The JSON of an answer. Undefined for a plain text. */
function read(event: string, text: string): Fields | undefined {
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        // It is told apart below.
    }
    if (SHAPES[event]?.(value)) return value as Fields;
    if (/^[{[]/.test(text))
        throw new Failed(
            `hook returned invalid ${LABELS[event] ?? event} JSON output`,
        );
    return undefined;
}

function plainText(event: string, text: string, isFree: boolean): Answer {
    if (NEEDS_JSON.includes(event) && !isFree)
        throw new Failed(
            event === 'Interrupt'
                ? 'Interrupt hook returned non-JSON stdout'
                : `hook returned invalid ${LABELS[event] ?? event} JSON output`,
        );
    return TAKES_TEXT.includes(event) ? { context: text } : {};
}

const fieldsOf = (value: unknown): Fields => (isRecord(value) ? value : {});
const contextOf = ({ hookSpecificOutput }: Fields) =>
    textOf(fieldsOf(hookSpecificOutput).additionalContext);
const textOf = (value: unknown) =>
    typeof value === 'string' ? value : undefined;
const isSet = (value: unknown) => value !== undefined && value !== null;

/** What Codex CLI's own words would allow here, but it doesn't support. */
function refuse(event: string, unsupported: Record<string, boolean>): void {
    for (const [name, isUsed] of Object.entries(unsupported))
        if (isUsed)
            throw new Failed(`${event} hook returned unsupported ${name}`);
}

function answerOf(event: string, said: Fields): Answer {
    const reason = textOf(said.reason);
    const isStopped = said.continue === false;
    const stopReason = textOf(said.stopReason);
    const context = contextOf(said);
    /** The reason of a refusal, without which it is none. */
    const refusal = () => {
        if (reason === undefined || !trimmed(reason))
            throw new Failed(
                `${event} hook returned decision:block without a non-empty reason`,
            );
        return reason;
    };
    const isRefused = said.decision === 'block';
    switch (event) {
        case 'PreToolUse':
            return { ...preToolUse(said), context };
        case 'PermissionRequest':
            return permission(said);
        case 'PostToolUse': {
            const { updatedMCPToolOutput: output } = fieldsOf(
                said.hookSpecificOutput,
            );
            // Then nothing else of its answer can make it fail.
            if (isStopped)
                return {
                    block:
                        trimmed(reason ?? '') ||
                        (stopReason ?? 'PostToolUse hook stopped execution'),
                    ...(said.suppressOutput === true || isSet(output)
                        ? {}
                        : { context }),
                };
            refuse(event, {
                suppressOutput: said.suppressOutput === true,
                updatedMCPToolOutput: isSet(output),
            });
            if (isRefused) return { block: refusal(), context };
            if (reason !== undefined)
                throw new Failed(
                    `${event} hook returned reason without decision`,
                );
            return { context };
        }
        case 'UserPromptSubmit':
            if (isStopped) return { end: stopReason ?? '', context };
            return { ...(isRefused ? { block: refusal() } : {}), context };
        case 'Stop':
        case 'SubagentStop':
            if (isStopped) return { end: stopReason ?? '' };
            return isRefused ? { block: trimmed(refusal()) } : {};
        case 'SubagentStart':
            return { context };
        default:
            return { ...(isStopped ? { end: stopReason ?? '' } : {}), context };
    }
}

function preToolUse(said: Fields): Answer {
    const event = 'PreToolUse';
    const {
        permissionDecision: choice,
        permissionDecisionReason: why,
        updatedInput: input,
    } = fieldsOf(said.hookSpecificOutput);
    refuse(event, {
        'continue:false': said.continue === false,
        stopReason: isSet(said.stopReason),
        suppressOutput: said.suppressOutput === true,
    });
    const fail = (what: string) => new Failed(`${event} hook returned ${what}`);
    // Its older words count only without the newer ones.
    if (![choice, why, input].some(isSet)) {
        const reason = textOf(said.reason);
        refuse(event, { 'decision:approve': said.decision === 'approve' });
        if (said.decision === 'block') {
            const why = trimmed(reason ?? '');
            if (why) return { block: why };
            throw fail('decision:block without a non-empty reason');
        }
        if (reason !== undefined) throw fail('reason without decision');
        return {};
    }
    if (isSet(input) && choice !== 'allow')
        throw fail('updatedInput without permissionDecision:allow');
    refuse(event, {
        'permissionDecision:allow': choice === 'allow' && !isSet(input),
        'permissionDecision:ask': choice === 'ask',
    });
    if (choice === 'allow') return { input };
    if (choice !== 'deny')
        throw fail('permissionDecisionReason without permissionDecision');
    const reason = trimmed(textOf(why) ?? '');
    if (reason) return { block: reason };
    throw fail(
        'permissionDecision:deny without a non-empty permissionDecisionReason',
    );
}

/** An `allow` doesn't count: as with every harness, a hook can't answer for the user. */
function permission(said: Fields): Answer {
    const { decision } = fieldsOf(said.hookSpecificOutput);
    const { behavior, message, interrupt, ...changes } = fieldsOf(decision);
    refuse('PermissionRequest', {
        'continue:false': said.continue === false,
        stopReason: isSet(said.stopReason),
        suppressOutput: said.suppressOutput === true,
        updatedInput: isSet(changes.updatedInput),
        updatedPermissions: isSet(changes.updatedPermissions),
        'interrupt:true': interrupt === true,
    });
    return behavior === 'deny'
        ? {
              block:
                  trimmed(textOf(message) ?? '') ||
                  'PermissionRequest hook denied approval',
          }
        : {};
}
