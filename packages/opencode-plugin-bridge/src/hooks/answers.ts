import { isRecord } from '../frontmatter.ts';
import type { HookDef } from '../types.ts';
import { codexAnswer } from './codex-answers.ts';
import type { Ending } from './processes.ts';

/** What a hook wants. Nothing set means that it has no objection, or couldn't be asked. */
export interface Answer {
    /** Refuses what it runs before, or objects to what it runs after, with the text for the model. */
    block?: string;
    /** Wants the user to be asked, with this reason. */
    ask?: string;
    /** The tool's input, to replace the whole one. */
    input?: unknown;
    /** Text to add for the model. */
    context?: string;
    /** Ends the turn, with a reason for the user. */
    end?: string;
    /** In place of the tool's result, or the user's prompt. */
    instead?: unknown;
    /** Why it couldn't be asked. For the log: it can hold what the hook printed. */
    failure?: string;
}

/** What a hook said, before its harness's rules for it are applied. */
export interface Reply extends Partial<Ending> {
    /** Set when no usable reply came at all. */
    error?: string;
}

const MAX_CONTEXT = 10_000;
const DECISIONS = ['allow', 'deny', 'ask', 'defer'];
const isOptional = (value: unknown, type: string) =>
    value === undefined || typeof value === type;

/** Claude Code's answer in JSON. Throws when it isn't one. */
function readClaude(event: string, value: Record<string, unknown>): Answer {
    const { decision, reason, stopReason, hookSpecificOutput } = value;
    if (
        !isOptional(value.continue, 'boolean') ||
        !isOptional(reason, 'string') ||
        !isOptional(stopReason, 'string') ||
        !isOptional(value.systemMessage, 'string') ||
        !['approve', 'block', undefined].includes(decision as string)
    )
        throw new Error('its JSON has a field of the wrong type');
    const answer: Answer = {};
    if (decision === 'block')
        answer.block = String(reason ?? 'Blocked by hook');
    if (value.continue === false) answer.end = String(stopReason ?? '');
    if (hookSpecificOutput === undefined) return answer;
    if (
        !isRecord(hookSpecificOutput) ||
        hookSpecificOutput.hookEventName !== event
    )
        throw new Error(`its hookSpecificOutput is not one for ${event}`);
    const {
        additionalContext,
        permissionDecision,
        permissionDecisionReason,
        updatedInput,
        updatedToolOutput,
        updatedMCPToolOutput,
        decision: request,
    } = hookSpecificOutput;
    if (
        !isOptional(additionalContext, 'string') ||
        !isOptional(permissionDecisionReason, 'string') ||
        (permissionDecision !== undefined &&
            !DECISIONS.includes(String(permissionDecision))) ||
        (updatedInput !== undefined && !isRecord(updatedInput))
    )
        throw new Error('its hookSpecificOutput has a field that is not valid');
    if (additionalContext) answer.context = String(additionalContext);
    if (event === 'PreToolUse') {
        const why = String(permissionDecisionReason ?? 'Blocked by hook');
        if (permissionDecision === 'deny') answer.block = why;
        // It hands the call over to the program that started Claude Code. Here the user is that.
        if (permissionDecision === 'ask' || permissionDecision === 'defer')
            answer.ask = String(permissionDecisionReason ?? '');
        if (updatedInput !== undefined && permissionDecision !== 'defer')
            answer.input = updatedInput;
    }
    if (event === 'PostToolUse')
        answer.instead = updatedToolOutput ?? updatedMCPToolOutput;
    if (event === 'PermissionRequest' && request !== undefined) {
        if (!isRecord(request)) throw new Error('its decision is not valid');
        if (request.behavior === 'deny')
            answer.block = String(request.message ?? 'Denied by hook');
    }
    return answer;
}

/** Reads what a hook of Claude Code printed or sent. Text that isn't JSON is no answer. */
export function claudeJson(
    event: string,
    text: string,
): Answer | 'text' | undefined {
    const trimmed = text.trim();
    if (!trimmed) return undefined;
    if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return 'text';
    return readClaude(event, JSON.parse(trimmed) as Record<string, unknown>);
}

/** Events where the text that a command prints is meant for the model. */
const TAKES_TEXT = ['UserPromptSubmit', 'SessionStart', 'PreCompact'];

interface About {
    /** What to call the hook towards the model: its command or address. */
    label: string;
    /** Its plugin's key. */
    key: string;
}

/** What a `command` hook of Claude Code wants, given how it ended (ADR 0007). */
export function claudeAnswer(
    { moment, handler }: HookDef,
    { label, key }: About,
    { error, code, timedOut, stdout = '', stderr = '', held }: Reply,
): Answer {
    const failed = (why: string): Answer =>
        handler.onFailure === 'block'
            ? {
                  block: `[${label}]: ${timedOut ? 'timed out' : 'failed'}; blocking because onFailure is "block"${why && !timedOut ? `\n${why}` : ''}`,
                  failure: why,
              }
            : { failure: why };
    const errors = stderr.trim() || 'No stderr output';
    if (error !== undefined) return failed(error);
    let said: Answer | 'text' | undefined;
    let invalid: string | undefined;
    try {
        said = claudeJson(moment, stdout);
    } catch (problem) {
        invalid = problem instanceof Error ? problem.message : String(problem);
    }
    const json = said === 'text' ? undefined : said;
    if (code === 2) {
        // The harness asks for a decision in JSON here, and a script that isn't there ends the same way.
        if (moment === 'PermissionRequest') return json ?? failed(errors);
        if (
            ['Stop', 'SubagentStop', 'UserPromptSubmit'].includes(moment) &&
            !stdout.trim() &&
            /No such file|can't open/.test(stderr)
        )
            return failed(errors);
        return {
            ...json,
            block:
                json?.block ??
                `[${label}]: ${errors}\n\nThis hook comes from the ${key} plugin.`,
        };
    }
    if (invalid !== undefined) return failed(invalid);
    if (code !== 0)
        return json &&
            (handler.onFailure !== 'block' || json.block !== undefined)
            ? json
            : failed(errors);
    if (held && json && json.block === undefined) {
        const why = 'its output was still open, so more could have come';
        // It grants, rewrites or adds something, and what was still to come could have been a refusal.
        return moment === 'PreToolUse'
            ? { block: `[${label}]: ${why}`, failure: why }
            : { failure: why };
    }
    return said === 'text' && TAKES_TEXT.includes(moment)
        ? { context: stdout.trim() }
        : (json ?? {});
}

/** What another type of hook of Claude Code wants, given the text that came back, or why none did. */
export function claudeReply(
    { moment, type, handler }: HookDef,
    { label }: Pick<About, 'label'>,
    { error, timedOut, stdout = '' }: Reply,
): Answer {
    const failed = (why: string): Answer => {
        if (handler.onFailure !== 'block') return { failure: why };
        const how = timedOut ? 'timed out' : 'failed';
        const more =
            type === 'mcp_tool'
                ? // Its server can have written the reason, so that is only in the log.
                  ' and the hook got no usable answer from its MCP server'
                : timedOut
                  ? ''
                  : `\n${why}`;
        return {
            block: `[${label}]: ${how}; blocking because onFailure is "block"${more}`,
            failure: why,
        };
    };
    if (error !== undefined) return failed(error);
    try {
        const said = claudeJson(moment, stdout);
        if (said !== 'text') return said ?? {};
    } catch (problem) {
        return failed(problem instanceof Error ? problem.message : 'not JSON');
    }
    return type === 'mcp_tool' && TAKES_TEXT.includes(moment)
        ? { context: stdout.trim() }
        : failed('its answer is not JSON');
}

/** What a hook that couldn't be asked at all means to its harness. */
export function noAnswer(hook: HookDef, about: About, error: string): Answer {
    if (hook.format === 'codex') return codexAnswer(hook, { error });
    if (hook.format !== 'claude') return copilotAnswer(hook, about, { error });
    // Claude Code has no `onFailure` for those that a model decides.
    if (hook.type === 'prompt' || hook.type === 'agent')
        return { failure: error };
    return hook.type === 'command'
        ? claudeAnswer(hook, about, { error })
        : claudeReply(hook, about, { error });
}

/** What a hook of Copilot CLI wants, given how it ended or what its server sent (ADR 0007). */
export function copilotAnswer(
    { moment, format }: HookDef,
    { key }: About,
    { error, code, timedOut, stdout = '', stderr = '' }: Reply,
): Answer {
    // It lets the call through then, unlike for any other failure.
    if (timedOut) return { failure: 'timed out' };
    const said = copilotJson(stdout);
    if (error !== undefined || code !== 0) {
        const failure = error ?? (stderr.trim() || `exit code ${code}`);
        if (moment === 'PreToolUse')
            return code === 2
                ? {
                      block: `Denied by preToolUse hook: ${String(copilotReason(said, format) ?? 'hook exited with code 2')}`,
                      failure,
                  }
                : {
                      block: `Denied by preToolUse hook from "${key}" (hook errored)`,
                      failure,
                  };
        if (moment === 'PermissionRequest')
            return {
                block:
                    code === 2
                        ? 'Permission denied by hook.'
                        : 'Permission request hook failed',
                failure,
            };
        if (moment === 'PostToolUseFailure' && code === 2 && stderr.trim())
            return { context: stderr.trim() };
        return { failure };
    }
    if (!said)
        return stdout.trim() ? { failure: 'it sent no JSON object' } : {};
    const { additionalContext, decision, reason } = said;
    const answer: Answer = {};
    if (typeof additionalContext === 'string' && additionalContext)
        answer.context = additionalContext;
    switch (moment) {
        case 'PreToolUse': {
            const { choice, input, context } = copilotChoice(said, format);
            const why = copilotReason(said, format);
            if (choice === 'deny')
                answer.block = `Denied by preToolUse hook: ${String(why ?? 'No reason provided')}`;
            if (choice === 'ask') answer.ask = String(why ?? '');
            if (input !== undefined) answer.input = input;
            if (typeof context === 'string' && context)
                answer.context = context;
            break;
        }
        case 'PermissionRequest': {
            // Its form in Claude Code doesn't count, whatever the spelling of the event.
            const { behavior, message } = said;
            if (behavior === 'deny')
                answer.block = String(message ?? 'Permission denied by hook.');
            break;
        }
        case 'PostToolUse':
            if (decision === 'block')
                answer.block = `Tool result blocked: ${String(reason ?? 'No reason provided')}`;
            if (isRecord(said.modifiedResult))
                answer.instead = said.modifiedResult.textResultForLlm;
            break;
        case 'UserPromptSubmit':
            if (decision === 'block')
                answer.block = String(reason ?? 'No reason provided');
            // It answers the prompt itself.
            else if (said.handled === true)
                answer.block = String(
                    said.responseContent ?? 'Handled by hook',
                );
            if (typeof said.modifiedPrompt === 'string')
                answer.instead = said.modifiedPrompt;
            break;
        case 'Stop':
        case 'SubagentStop':
            // Without a reason it doesn't go on.
            if (decision === 'block' && typeof reason === 'string' && reason)
                answer.block = reason;
    }
    return answer;
}

function copilotJson(stdout: string): Record<string, unknown> | undefined {
    const text = stdout
        .split('\n')
        .filter((line) => !/^\s*\{\s*"type"\s*:\s*"progress"/.test(line))
        .join('\n')
        .trim();
    try {
        const value: unknown = JSON.parse(text);
        return isRecord(value) ? value : undefined;
    } catch {
        return undefined;
    }
}

/** Only with an event spelt as in Claude Code does its form of the answer count too. */
const nested = (said: Record<string, unknown>, format: HookDef['format']) =>
    format === 'pascal' && isRecord(said.hookSpecificOutput)
        ? said.hookSpecificOutput
        : {};

function copilotChoice(
    said: Record<string, unknown>,
    format: HookDef['format'],
) {
    const own = nested(said, format);
    return {
        choice: said.permissionDecision ?? own.permissionDecision,
        input: said.modifiedArgs ?? own.updatedInput,
        context: said.additionalContext ?? own.additionalContext,
    };
}

const copilotReason = (
    said: Record<string, unknown> | undefined,
    format: HookDef['format'],
) =>
    said &&
    (said.permissionDecisionReason ??
        nested(said, format).permissionDecisionReason);

/** Text of a hook, ready for the model: not longer than its harness allows, and unable to pose as it. */
export const forModel = (text: string) =>
    harmless(
        text.length > MAX_CONTEXT
            ? `${text.slice(0, MAX_CONTEXT)}\n[cut off by the bridge]`
            : text,
    );

/** The same for a text of the right length. */
export const harmless = (text: string) =>
    text.replace(/<(\/?system[-_]reminder)/gi, '&lt;$1');
