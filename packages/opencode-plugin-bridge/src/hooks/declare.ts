import type { Budget } from '../budget.ts';
import { isFile, readText } from '../files.ts';
import { isRecord } from '../frontmatter.ts';
import type { HookDef, HookType, SkippedComponent } from '../types.ts';

/** The hooks a plugin declares. */
export interface DeclaredHooks {
    hooks: HookDef[];
    skippedHooks: SkippedComponent[];
    issues: string[];
    /** Why its harness doesn't load the plugin at all, if a hook makes it do so. */
    unusable?: string;
}

const EVERY: HookType[] = ['command', 'http', 'mcp_tool', 'prompt', 'agent'];
const PLAIN: HookType[] = ['command', 'http', 'mcp_tool'];

/** Claude Code's events that the bridge carries over, with the types of hook that it runs on each. */
const CLAUDE_EVENTS: Record<string, HookType[]> = {
    PreToolUse: EVERY,
    PostToolUse: EVERY,
    PostToolUseFailure: EVERY,
    PostToolBatch: EVERY,
    UserPromptSubmit: EVERY,
    Stop: EVERY,
    SubagentStop: EVERY,
    PermissionRequest: PLAIN,
    SessionStart: ['command', 'mcp_tool'],
    SessionEnd: PLAIN,
    SubagentStart: PLAIN,
    PreCompact: PLAIN,
    PostCompact: PLAIN,
    Notification: PLAIN,
    StopFailure: PLAIN,
    Interrupt: PLAIN,
};

const NO_MOMENT = 'opencode has no such moment';
const NO_FEATURE = 'opencode has no such feature';

/** Those that it doesn't, and why. */
const CLAUDE_OTHERS: Record<string, string> = {
    ConfigChange: NO_MOMENT,
    CwdChanged: NO_MOMENT,
    DirectoryAdded: NO_MOMENT,
    Elicitation: 'a hook cannot answer a form of opencode',
    ElicitationResult: 'a hook cannot answer a form of opencode',
    FileChanged: NO_MOMENT,
    InstructionsLoaded: NO_MOMENT,
    MessageDisplay: NO_MOMENT,
    PermissionDenied: NO_FEATURE,
    PostModelSwitch: NO_MOMENT,
    PreModelSwitch: NO_MOMENT,
    PreSkillShellCommand:
        'the bridge runs the shell commands of a skill without asking a hook',
    Setup: NO_MOMENT,
    TaskCompleted: NO_FEATURE,
    TaskCreated: NO_FEATURE,
    TeammateIdle: NO_FEATURE,
    UserPromptExpansion: 'opencode shows a command only once it is expanded',
    WorktreeCreate: NO_FEATURE,
    WorktreeRemove: NO_FEATURE,
};

/** Copilot CLI's events, in its own spelling, and in Claude Code's. */
const COPILOT_EVENTS: Record<string, string> = {
    preToolUse: 'PreToolUse',
    preMcpToolCall: 'PreMcpToolCall',
    postToolUse: 'PostToolUse',
    postToolUseFailure: 'PostToolUseFailure',
    userPromptSubmitted: 'UserPromptSubmit',
    sessionStart: 'SessionStart',
    sessionEnd: 'SessionEnd',
    agentStop: 'Stop',
    subagentStart: 'SubagentStart',
    subagentStop: 'SubagentStop',
    permissionRequest: 'PermissionRequest',
    preCompact: 'PreCompact',
    notification: 'Notification',
    errorOccurred: 'ErrorOccurred',
};
const PASCAL = new Set(Object.values(COPILOT_EVENTS));

/** In Claude Code, a malformed hook for one of these takes the whole plugin away. */
const GUARDS = ['PreToolUse', 'PermissionRequest', 'PreSkillShellCommand'];

const isText = (value: unknown) => typeof value === 'string';
const isTexts = (value: unknown) => Array.isArray(value) && value.every(isText);
const isTextMap = (value: unknown) =>
    isRecord(value) && Object.values(value).every(isText);
const isFlag = (value: unknown) => typeof value === 'boolean';
const isSeconds = (value: unknown) => typeof value === 'number' && value > 0;
const isUrl = (value: unknown) => isText(value) && URL.canParse(String(value));

type Check = (value: unknown) => boolean;
/** Whether a field is as it has to be, when it is there at all. */
const fits = (fields: Record<string, unknown>, checks: Record<string, Check>) =>
    Object.entries(checks).every(
        ([name, check]) => fields[name] === undefined || check(fields[name]),
    );

const CLAUDE_COMMON: Record<string, Check> = {
    timeout: isSeconds,
    if: isText,
    statusMessage: isText,
    once: isFlag,
};
const onFailure: Check = (value) => value === 'block' || value === 'continue';
const CLAUDE_FIELDS: Record<
    HookType,
    { needs: string[]; checks: Record<string, Check> }
> = {
    command: {
        needs: ['command'],
        checks: {
            command: isText,
            args: isTexts,
            async: isFlag,
            asyncRewake: isFlag,
            shell: (value) => value === 'bash' || value === 'powershell',
            onFailure,
        },
    },
    http: {
        needs: ['url'],
        checks: {
            url: isUrl,
            headers: isTextMap,
            allowedEnvVars: isTexts,
            onFailure,
        },
    },
    mcp_tool: {
        needs: ['server', 'tool'],
        checks: { server: isText, tool: isText, input: isRecord, onFailure },
    },
    prompt: {
        needs: ['prompt'],
        checks: { prompt: isText, model: isText, continueOnBlock: isFlag },
    },
    agent: { needs: ['prompt'], checks: { prompt: isText, model: isText } },
};

function isClaudeHandler(value: unknown): value is Record<string, unknown> {
    if (!isRecord(value) || !isText(value.type)) return false;
    const type = String(value.type);
    if (!Object.hasOwn(CLAUDE_FIELDS, type)) return false;
    const { needs, checks } = CLAUDE_FIELDS[type as HookType];
    return (
        needs.every((name) => value[name] !== undefined) &&
        fits(value, { ...CLAUDE_COMMON, ...checks })
    );
}

/** Where a set of hooks comes from. */
export interface HookSource {
    /** For messages, such as `hooks/hooks.json`. */
    name: string;
    /** The folder that `COPILOT_HOOK_DIR` names. */
    directory: string;
    events: unknown;
}

/** Reads a hooks file. As in both CLIs, comments aren't allowed. */
export function readHooksFile(
    file: string,
    allowMark: boolean,
    budget: Budget,
): Record<string, unknown> | undefined {
    const text = isFile(file) ? readText(file, budget) : undefined;
    try {
        const value: unknown = JSON.parse(
            allowMark ? (text ?? '').replace(/^\uFEFF/, '') : (text ?? ''),
        );
        return isRecord(value) ? value : undefined;
    } catch {
        return undefined;
    }
}

/**
 * The events in a hooks file of Claude Code, which has them under `hooks`. Undefined when there are none,
 * and `malformed` when that makes Claude Code drop the plugin.
 */
export function claudeEvents(
    content: Record<string, unknown>,
): Record<string, unknown> | 'malformed' | undefined {
    if (isRecord(content.hooks)) return content.hooks;
    return content.hooks !== undefined ||
        GUARDS.some((name) => Object.hasOwn(content, name))
        ? 'malformed'
        : undefined;
}

/**
 * Reads hooks as Claude Code does. All sources count, and `instead` replaces what they declare for the
 * events it has.
 */
export function readClaudeHooks(
    sources: HookSource[],
    instead?: HookSource,
): DeclaredHooks {
    const result: DeclaredHooks = { hooks: [], skippedHooks: [], issues: [] };
    const skipped = new Map<string, string>();
    const replaced = isRecord(instead?.events) ? instead.events : {};
    const all = [
        ...sources.map((source) => ({
            ...source,
            events: Object.entries(
                isRecord(source.events) ? source.events : {},
            ).filter(([event]) => !Object.hasOwn(replaced, event)),
        })),
        ...(instead ? [{ ...instead, events: Object.entries(replaced) }] : []),
    ];
    for (const { name, directory, events } of all)
        for (const [event, value] of events) {
            const malformed = () => {
                if (GUARDS.includes(event))
                    result.unusable ??= `Claude Code does not load it: a ${event} hook in ${name} is not valid`;
                else
                    result.issues.push(
                        `a ${event} hook in ${name} is not valid, so it is left out`,
                    );
            };
            const types = lookUp(CLAUDE_EVENTS, event);
            if (!types) {
                // A wrapper where none belongs hides what is in it.
                if (
                    event === 'hooks' &&
                    isRecord(value) &&
                    GUARDS.some((guard) => Object.hasOwn(value, guard))
                )
                    result.unusable ??= `Claude Code does not load it: the hooks in ${name} are not valid`;
                skipped.set(
                    event,
                    lookUp(CLAUDE_OTHERS, event) ??
                        'Claude Code has no such event',
                );
                if (!GUARDS.includes(event)) continue;
            }
            if (!Array.isArray(value)) {
                malformed();
                continue;
            }
            for (const group of value) {
                if (
                    !isRecord(group) ||
                    !fits(group, { matcher: isText }) ||
                    !Array.isArray(group.hooks)
                ) {
                    malformed();
                    continue;
                }
                for (const handler of group.hooks) {
                    if (!isClaudeHandler(handler)) {
                        malformed();
                        continue;
                    }
                    const type = handler.type as HookType;
                    if (!types) continue;
                    if (!types.includes(type)) {
                        skipped.set(
                            `${event} (${type})`,
                            event === 'PermissionRequest' && type === 'prompt'
                                ? 'its answer has no effect in Claude Code'
                                : 'Claude Code does not run this type on this event',
                        );
                        continue;
                    }
                    result.hooks.push({
                        event,
                        moment: event,
                        type,
                        format: 'claude',
                        ...(isText(group.matcher)
                            ? { matcher: String(group.matcher) }
                            : {}),
                        handler,
                        directory,
                    });
                }
            }
        }
    result.skippedHooks = [...skipped].map(([id, reason]) => ({ id, reason }));
    return result;
}

const COPILOT_COMMANDS = [
    'command',
    'bash',
    'powershell',
    'linux',
    'osx',
    'windows',
];
/** Copilot CLI wants `https` for these, and wherever a header takes a variable. */
const COPILOT_GUARDS = ['PreToolUse', 'PreMcpToolCall', 'PermissionRequest'];

/** The user's own variables that loosen that. A repository can't set them. */
export const allowsLocal = (env: Record<string, string | undefined>) =>
    env.COPILOT_HOOK_ALLOW_LOCALHOST === '1';
const allowsPlain = (env: Record<string, string | undefined>) =>
    env.COPILOT_HOOK_ALLOW_HTTP_AUTH_HOOKS === '1';

export const isLocalHost = (host: string) =>
    /^(localhost|127(\.\d+){3}|\[::1\])$/i.test(host);

function isCopilotHandler(
    value: unknown,
    moment: string,
    env: Record<string, string | undefined>,
): value is Record<string, unknown> {
    if (!isRecord(value)) return false;
    if (!fits(value, { timeoutSec: isSeconds, timeout: isSeconds }))
        return false;
    const { type = 'command' } = value;
    if (type === 'prompt')
        return moment === 'SessionStart' && isText(value.prompt);
    if (type === 'http') {
        if (
            !isUrl(value.url) ||
            !fits(value, { headers: isTextMap, allowedEnvVars: isTexts })
        )
            return false;
        const { protocol, hostname } = new URL(String(value.url));
        const plain =
            allowsPlain(env) ||
            (allowsLocal(env) && isLocalHost(hostname)) ||
            (!COPILOT_GUARDS.includes(moment) &&
                value.allowedEnvVars === undefined);
        return protocol === 'https:' || (protocol === 'http:' && plain);
    }
    return (
        type === 'command' &&
        [...COPILOT_COMMANDS, 'exec'].some(
            (name) => value[name] !== undefined,
        ) &&
        (value.exec === undefined ||
            COPILOT_COMMANDS.every((name) => value[name] === undefined)) &&
        fits(value, {
            ...Object.fromEntries(
                COPILOT_COMMANDS.map((name) => [name, isText]),
            ),
            exec: isText,
            args: isTexts,
            env: isTextMap,
            cwd: isText,
        })
    );
}

/** Reads a hooks file as Copilot CLI does: one malformed entry rejects all of it. */
export function readCopilotHooks(
    { name, directory, events }: HookSource,
    env: Record<string, string | undefined>,
): DeclaredHooks {
    const hooks: HookDef[] = [];
    const skipped = new Map<string, string>();
    const rejected = (what: string): DeclaredHooks => ({
        hooks: [],
        skippedHooks: [],
        issues: [
            `${name}: ${what} is not valid, so Copilot CLI runs no hook of this plugin`,
        ],
    });
    if (!isRecord(events)) return rejected('"hooks"');
    for (const [event, value] of Object.entries(events)) {
        const moment =
            lookUp(COPILOT_EVENTS, event) ??
            (PASCAL.has(event) ? event : undefined);
        if (moment === undefined) {
            skipped.set(
                event,
                event === 'userPromptTransformed'
                    ? NO_MOMENT
                    : 'Copilot CLI has no such event',
            );
            continue;
        }
        const camel = moment !== event;
        if (!Array.isArray(value)) return rejected(event);
        for (const entry of value) {
            if (!isRecord(entry) || !fits(entry, { matcher: isText }))
                return rejected(`a ${event} hook`);
            const nested = entry.hooks !== undefined;
            if (camel && entry.matcher === '')
                return rejected(`a ${event} hook`);
            if (nested && !Array.isArray(entry.hooks))
                return rejected(`a ${event} hook`);
            for (const handler of nested
                ? (entry.hooks as unknown[])
                : [entry]) {
                if (!isCopilotHandler(handler, moment, env))
                    return rejected(`a ${event} hook`);
                const { type = 'command' } = handler;
                if (type === 'prompt') {
                    skipped.set(
                        `${event} (prompt)`,
                        'it would start work in every new session',
                    );
                    continue;
                }
                hooks.push({
                    event,
                    moment,
                    type: type as HookType,
                    format: camel ? 'camel' : 'pascal',
                    ...(isText(entry.matcher)
                        ? { matcher: String(entry.matcher) }
                        : {}),
                    handler,
                    directory,
                });
            }
        }
    }
    return {
        hooks,
        skippedHooks: [...skipped].map(([id, reason]) => ({ id, reason })),
        issues: [],
    };
}

/** Copilot CLI's hooks of one file or manifest, wrapped as in `{ "version": 1, "hooks": {...} }`. */
export function copilotEvents(
    content: Record<string, unknown>,
): { events: unknown; off: boolean } | undefined {
    const { version, disableAllHooks, hooks } = content;
    if (version !== undefined && version !== 1) return undefined;
    if (disableAllHooks !== undefined && !isFlag(disableAllHooks))
        return undefined;
    return isRecord(hooks)
        ? { events: hooks, off: disableAllHooks === true }
        : undefined;
}

/** The schema of the portable hooks of Agent Plugins 1.1, a format of its own. */
export function isPortable(content: Record<string, unknown> | undefined) {
    return /^https:\/\/agent-plugins\.org\/schemas\/1\..*hooks/.test(
        String(content?.$schema),
    );
}

function lookUp<T>(table: Record<string, T>, name: string): T | undefined {
    return Object.hasOwn(table, name) ? table[name] : undefined;
}
