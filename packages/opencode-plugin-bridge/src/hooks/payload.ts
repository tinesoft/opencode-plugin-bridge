import { isRecord } from '../frontmatter.ts';
import type { HookDef } from '../types.ts';
import type { Payload } from './engine.ts';
import type { ModelRef } from './models.ts';
import { agentName, copilotAgentName } from './tools.ts';

/** What hooks are told of the session that they run in. */
export interface Session {
    id: string;
    /** For a subagent's: the session that started it, and the one that all of it belongs to. */
    parent?: string;
    root: string;
    agent?: string;
    /** It checks another session for an `agent` hook. */
    isVerifier?: boolean;
    model?: ModelRef;
    prompt?: string;
}

/** The fields of a hook's input that only its event has. */
export interface Fields {
    claude?: object;
    codex?: object;
    /** Copilot CLI's, in its own spelling. */
    copilot?: object;
    /** The name of the tool that they are about, in Claude Code's spelling. */
    tool?: string;
}

/** Fields that Claude Code's spelling has under another word. */
const RENAMED: Record<string, string> = {
    toolCallId: 'tool_use_id',
    toolArgs: 'tool_input',
    response: 'last_assistant_message',
};

const toSnake = (name: string) =>
    name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

/** What Copilot CLI gives a hook in Claude Code's spelling, from what it gives one in its own. */
const toPascal = (
    fields: object,
    /** The tool's name in that spelling. */
    tool?: string,
): object =>
    Object.fromEntries(
        Object.entries(fields)
            // It is in the fields that every event of a subagent has.
            .filter(([name]) => name !== 'agentName')
            .map(([name, value]) => [
                RENAMED[name] ?? toSnake(name),
                name === 'toolName' && tool !== undefined
                    ? tool
                    : // An input has the names of the tool.
                      isRecord(value) && name !== 'toolArgs'
                      ? toPascal(value)
                      : value,
            ]),
    );

/** Copilot CLI speaks to these as to those in its own spelling. */
const ONLY_CAMEL = ['PermissionRequest', 'SubagentStart', 'Notification'];

/** Codex CLI's events whose input doesn't tell how permissions are handled. */
const WITHOUT_MODE = ['PreCompact', 'PostCompact', 'SessionEnd'];
/** Those whose input can tell the folders of the project. */
const WITH_ROOTS = ['PreToolUse', 'PostToolUse', 'Stop', 'SubagentStop'];

/** The input of the hooks of one moment, in the words of their harness. */
export function payloadOf(
    { id, parent, root, agent = '', model, prompt, isVerifier }: Session,
    event: string,
    fields: Fields,
    cwd: string,
    /** Writes the transcript for them, and gives its path. */
    transcript: () => Promise<string>,
): Payload {
    const now = new Date();
    let written: Promise<string> | undefined;
    return async ({ format, event: spelt, handler }: HookDef) => {
        if (format === 'claude') {
            written ??= transcript();
            return {
                session_id: root,
                transcript_path: await written,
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
        if (format === 'codex')
            return {
                session_id: root,
                // One in Codex CLI's form doesn't exist here.
                transcript_path: null,
                cwd,
                hook_event_name: event,
                ...(event === 'SessionStart' || event === 'SessionEnd'
                    ? {}
                    : { turn_id: prompt ?? id }),
                ...(WITHOUT_MODE.includes(event)
                    ? {}
                    : { permission_mode: 'default' }),
                ...(parent ? { agent_id: id, agent_type: agent } : {}),
                ...(handler.includeWorkspaceRoots === true &&
                WITH_ROOTS.includes(event)
                    ? { workspace_roots: [cwd] }
                    : {}),
                ...fields.codex,
            };
        // The start and end of a subagent are events of the session above it.
        const isAbout = event === 'SubagentStart' || event === 'SubagentStop';
        const sessionId = isAbout ? (parent ?? id) : id;
        const about = parent
            ? {
                  agentId: id,
                  agentType: copilotAgentName(agent),
                  parentAgentId: parent,
              }
            : {};
        if (format === 'camel' || ONLY_CAMEL.includes(event))
            return {
                sessionId,
                timestamp: now.getTime(),
                cwd,
                ...(format === 'camel' ? about : toPascal(about)),
                ...fields.copilot,
            };
        return {
            hook_event_name: spelt,
            ...toPascal({ sessionId }),
            timestamp: now.toISOString(),
            cwd,
            ...toPascal(about),
            ...toPascal(fields.copilot ?? {}, fields.tool),
        };
    };
}
