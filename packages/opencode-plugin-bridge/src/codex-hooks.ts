import { createHash } from 'node:crypto';
import path from 'node:path';
import type { Budget } from './budget.ts';
import { codexMatcher } from './codex-matcher.ts';
import { trimmed } from './codex-text.ts';
import { contains, isFile, readText } from './files.ts';
import { isRecord } from './frontmatter.ts';
import type { HookDef } from './types.ts';

type Fields = Record<string, unknown>;

/** A hook as a plugin of Codex CLI declares it, before the user's approval is looked at. */
export interface CodexHook {
    /** The end of its key in Codex CLI: its file, event, group and place in that. */
    place: string;
    hook: Omit<HookDef, 'approval'>;
    /** Codex CLI's hash of it. Undefined when that can't be told for certain. */
    hash?: string;
    /** Why it can't run, whether the user approved it or not. */
    reason?: string;
}

export interface CodexHooks {
    hooks: CodexHook[];
    /** The files that they are written in. */
    files: string[];
    /** Whether one of these was refused, so that there can be more hooks. */
    isIncomplete: boolean;
}

/** The events of Codex CLI, in its order, and whether their matcher counts. */
const EVENTS: Record<string, boolean> = {
    PreModelRequest: false,
    PostModelRequest: false,
    PreToolUse: true,
    PermissionRequest: true,
    PostToolUse: true,
    PreCompact: true,
    PostCompact: true,
    SessionStart: true,
    SessionEnd: true,
    UserPromptSubmit: false,
    SubagentStart: true,
    SubagentStop: true,
    Stop: false,
    Interrupt: false,
};
const NO_MOMENT = ['PreModelRequest', 'PostModelRequest'];
/** The events at which a hook can add a text for the model. */
const TAKES_CONTEXT = [
    'PreToolUse',
    'PostToolUse',
    'SessionStart',
    'UserPromptSubmit',
    'SubagentStart',
];
const DEFAULT_LIMIT = 2500;
const MAX_MCP_LIMIT = 10_000;

/** A number as its file spells it, which counts in Codex CLI's hash. */
class Num {
    readonly value: number;
    /** Undefined on a system that doesn't tell. */
    readonly source: string | undefined;

    constructor(value: number, source: string | undefined) {
        this.value = value;
        this.source = source;
    }
}

type Reviver = (
    key: string,
    value: unknown,
    context?: { source?: string },
) => unknown;

/** JSON as strict as Codex CLI reads it: no comments, no byte order mark. Throws when it isn't any. */
function parseExact(text: string): unknown {
    const keep: Reviver = (_, value, context) =>
        typeof value === 'number' ? new Num(value, context?.source) : value;
    return JSON.parse(text, keep) as unknown;
}

/**
 * Reads the hooks of a plugin from where Codex CLI takes them: what its manifest names or holds, or else
 * `hooks/hooks.json`, which an Agent Plugins package doesn't have.
 */
export function readCodexHooks(
    root: string,
    {
        file: manifestFile,
        hooks: value,
        isStandard,
    }: { file: string; hooks: unknown; isStandard: boolean },
    /** The files that a field of the manifest names. */
    pathsOf: (value: unknown) => string[],
    issues: string[],
    budget: Budget,
): CodexHooks {
    const result: CodexHooks = { hooks: [], files: [], isIncomplete: false };
    const read = (file: string, use: (content: unknown) => void) => {
        result.files.push(file);
        if (!isFile(file)) return;
        if (!contains(root, file)) {
            issues.push(`hooks file leads outside the plugin: ${file}`);
            return;
        }
        const { refusals } = budget;
        const text = readText(file, budget);
        if (budget.refusals > refusals) {
            result.isIncomplete = true;
            return;
        }
        try {
            use(parseExact(text ?? ''));
        } catch (error) {
            // It has no end, or goes too deep to be gone through.
            if (error instanceof RangeError) {
                result.isIncomplete = true;
                budget.refuse(file, 'is nested too deep');
            } else issues.push(`${file} is not a valid hooks file`);
        }
    };
    const add = (place: string, directory: string, events: Fields) =>
        result.hooks.push(...hooksOf(place, directory, events));

    const items = Array.isArray(value) ? value : [value];
    if (items.length && items.every(isRecord)) {
        let isUsed = false;
        read(manifestFile, (content) => {
            const manifest = isRecord(content) ? content : {};
            const own = isStandard
                ? (manifest.extensions as Fields)['com.openai']
                : manifest;
            const lists = [(own as Fields).hooks].flat().map(readFile);
            isUsed = lists.every((events) => events !== undefined);
            if (isUsed)
                for (const [index, events] of lists.entries())
                    add(
                        `plugin.json#hooks[${index}]`,
                        path.dirname(manifestFile),
                        events ?? {},
                    );
        });
        if (isUsed || result.isIncomplete) return result;
    }
    const arePaths = items.every(isText);
    if (!arePaths && (value ?? undefined) !== undefined)
        issues.push('"hooks" has something that Codex CLI does not take');
    const named = arePaths ? pathsOf(value) : [];
    if (!named.length && isStandard) return result;
    for (const file of named.length
        ? named
        : [path.join(root, 'hooks', 'hooks.json')])
        read(file, (content) => {
            const events = readFile(content);
            if (events)
                add(
                    path.relative(root, file).replaceAll('\\', '/'),
                    path.dirname(file),
                    events,
                );
            else
                issues.push(
                    `${file} has something that Codex CLI does not take, so it runs none of its hooks`,
                );
        });
    return result;
}

const isText = (value: unknown) => typeof value === 'string';
const isBoolean = (value: unknown) => typeof value === 'boolean';
const isCount = (value: unknown) =>
    value instanceof Num &&
    (value.source === undefined
        ? Number.isInteger(value.value) && value.value >= 0
        : /^\d+$/.test(value.source));
/** For a field that can be missing. `null` is the same to Codex CLI, but not for a switch or a list. */
const orNone = (test: (value: unknown) => boolean) => (value: unknown) =>
    value === undefined || value === null || test(value);
const orMissing = (test: (value: unknown) => boolean) => (value: unknown) =>
    value === undefined || test(value);
const fits = (
    value: Fields,
    fields: Record<string, (value: unknown) => boolean>,
) => Object.entries(fields).every(([name, test]) => test(value[name]));

const SHARED = {
    timeout: orNone(isCount),
    statusMessage: orNone(isText),
    onFailure: orNone((value) => value === 'continue' || value === 'block'),
    includeWorkspaceRoots: orMissing(isBoolean),
    additionalContextLimit: orNone(isCount),
};
/**
 * Codex CLI passes an input through TOML, which has no `null`, and no integer that needs all 64 bits for its
 * size. One that needs more it takes, as a text.
 */
const isTooLarge = ({ source = '' }: Num) =>
    /^\d+$/.test(source) &&
    BigInt(source) >= 2n ** 63n &&
    BigInt(source) < 2n ** 64n;
const isInput = (value: unknown): boolean =>
    value !== null &&
    (value instanceof Num
        ? !isTooLarge(value)
        : Array.isArray(value)
          ? value.every(isInput)
          : !isRecord(value) || Object.values(value).every(isInput));

function isHandler(value: unknown): value is Fields {
    if (!isRecord(value)) return false;
    if (value.type === 'command')
        return fits(value, {
            ...SHARED,
            command: isText,
            commandWindows: orNone(isText),
            command_windows: orNone(isText),
            async: orMissing(isBoolean),
        });
    if (value.type === 'mcp_tool')
        return fits(value, {
            ...SHARED,
            server: isText,
            tool: isText,
            input: orMissing((input) => isRecord(input) && isInput(input)),
        });
    return value.type === 'prompt' || value.type === 'agent';
}

const isGroup = (value: unknown): value is Fields =>
    isRecord(value) &&
    fits(value, {
        matcher: orNone(isText),
        hooks: orMissing(
            (hooks) => Array.isArray(hooks) && hooks.every(isHandler),
        ),
    });

/** The events of a hooks file. As in Codex CLI, one thing of the wrong type loses all of it. */
function readFile(content: unknown): Fields | undefined {
    if (!isRecord(content)) return undefined;
    const { description, hooks = {}, ...rest } = content;
    return orNone(isText)(description) &&
        !Object.keys(rest).length &&
        isRecord(hooks) &&
        Object.keys(EVENTS).every((event) =>
            orMissing(
                (groups) => Array.isArray(groups) && groups.every(isGroup),
            )(hooks[event]),
        )
        ? hooks
        : undefined;
}

const snake = (event: string) =>
    event.replace(/(?!^)[A-Z]/g, '_$&').toLowerCase();

function hooksOf(file: string, directory: string, events: Fields): CodexHook[] {
    return Object.entries(EVENTS).flatMap(([event, hasMatcher]) =>
        ((events[event] ?? []) as Fields[]).flatMap((group, index) => {
            const matcher = hasMatcher
                ? ((group.matcher as string | null) ?? undefined)
                : undefined;
            return ((group.hooks ?? []) as Fields[]).map((handler, position) =>
                hookOf(
                    `${file}:${snake(event)}:${index}:${position}`,
                    { event, matcher, directory },
                    handler,
                ),
            );
        }),
    );
}

function hookOf(
    place: string,
    {
        event,
        matcher,
        directory,
    }: { event: string; matcher: string | undefined; directory: string },
    declared: Fields,
): CodexHook {
    const type = declared.type as HookDef['type'];
    const handler = withDefaults(event, declared);
    const hash =
        handler &&
        hashOf({
            event_name: snake(event),
            hooks: [{ ...handler, additionalContextLimit: limitFor(handler) }],
            matcher,
        });
    const reason = whyNot(event, matcher, type, handler);
    return {
        place,
        hook: {
            event,
            moment: event,
            type,
            format: 'codex',
            ...(matcher === undefined ? {} : { matcher }),
            handler: record(plain({ ...handler, type: undefined })),
            directory,
        },
        ...(hash === undefined ? {} : { hash }),
        ...(reason === undefined ? {} : { reason }),
    };
}

const record = (value: unknown) => (isRecord(value) ? value : {});

/** What Codex CLI hashes: the fields with their defaults filled in. Undefined for a type that it doesn't run. */
function withDefaults(event: string, declared: Fields): Fields | undefined {
    const { type, statusMessage, onFailure, includeWorkspaceRoots } = declared;
    if (type !== 'command' && type !== 'mcp_tool') return undefined;
    const number = (name: string) => (declared[name] as Num | null)?.value;
    const isShort = event === 'SessionEnd' || event === 'Interrupt';
    const timeout = Math.max(1, number('timeout') ?? (isShort ? 1 : 600));
    let limit = TAKES_CONTEXT.includes(event)
        ? number('additionalContextLimit')
        : undefined;
    if (type === 'mcp_tool' && limit !== undefined)
        limit = limit > 0 ? Math.min(limit, MAX_MCP_LIMIT) : MAX_MCP_LIMIT;
    const { command, commandWindows, command_windows: windows } = declared;
    return {
        type,
        ...(type === 'command'
            ? {
                  command:
                      (process.platform === 'win32'
                          ? (commandWindows ?? windows)
                          : undefined) ?? command,
                  async: declared.async ?? false,
              }
            : {
                  server: declared.server,
                  tool: declared.tool,
                  input: declared.input ?? {},
              }),
        timeout: isShort ? Math.min(3, timeout) : timeout,
        statusMessage: statusMessage ?? undefined,
        onFailure: onFailure ?? undefined,
        includeWorkspaceRoots: includeWorkspaceRoots === true || undefined,
        additionalContextLimit: limit,
    };
}

const limitFor = ({ additionalContextLimit: limit }: Fields) =>
    limit === DEFAULT_LIMIT ? undefined : limit;

/** Why a hook can't run, as Codex CLI's own rules have it or since opencode has nothing like it. */
function whyNot(
    event: string,
    matcher: string | undefined,
    type: string,
    handler: Fields | undefined,
): string | undefined {
    if (!handler) return `Codex CLI does not run ${type} hooks`;
    if (type === 'mcp_tool' && event === 'SessionEnd')
        return 'Codex CLI does not run mcp_tool hooks on this event';
    const { command, server, tool, onFailure, async: isAsync } = handler;
    if (
        [command, server, tool].some(
            (text) => isText(text) && !trimmed(String(text)),
        )
    )
        return 'it names nothing to run';
    if (
        onFailure === 'block' &&
        (isAsync || event === 'SessionEnd' || NO_MOMENT.includes(event))
    )
        return 'Codex CLI does not load it, since it cannot block';
    if (NO_MOMENT.includes(event)) return 'opencode has no such moment';
    if (!codexMatcher(matcher)) return 'its matcher cannot be read';
    return isExact(handler.input)
        ? undefined
        : 'its input has a number that JavaScript cannot hold';
}

/** Whether every number in it stays what it is. */
function isExact(value: unknown): boolean {
    if (value instanceof Num) {
        const { value: number, source = '' } = value;
        return (
            Number.isFinite(number) &&
            (!/^-?\d+$/.test(source) || BigInt(source) === BigInt(number))
        );
    }
    return typeof value !== 'object' || value === null
        ? true
        : Object.values(value).every(isExact);
}

/** A value with its numbers as JavaScript has them. */
function plain(value: unknown): unknown {
    if (value instanceof Num) return value.value;
    if (Array.isArray(value)) return value.map(plain);
    return isRecord(value)
        ? Object.fromEntries(
              Object.entries(value)
                  .filter(([, item]) => item !== undefined)
                  .map(([name, item]) => [name, plain(item)]),
          )
        : value;
}

/** Codex CLI's hash of a declaration: that of its JSON with sorted keys. Undefined when a number can't be told. */
function hashOf(declaration: Fields): string | undefined {
    const text = canonical(declaration);
    return text === undefined
        ? undefined
        : `sha256:${createHash('sha256').update(text).digest('hex')}`;
}

const byBytes = (a: string, b: string) =>
    Buffer.compare(Buffer.from(a), Buffer.from(b));

function canonical(value: unknown): string | undefined {
    if (value instanceof Num) return exactNumber(value.source);
    // A timeout or a limit, which JavaScript would write in another way from here on.
    if (typeof value === 'number')
        return Number.isSafeInteger(value) ? String(value) : undefined;
    if (typeof value !== 'object' || value === null)
        return JSON.stringify(value);
    const parts = Array.isArray(value)
        ? value.map(canonical)
        : Object.entries(value)
              .filter(([, item]) => item !== undefined)
              .sort(([a], [b]) => byBytes(a, b))
              .map(([name, item]) => {
                  const text = canonical(item);
                  return text && `${JSON.stringify(name)}:${text}`;
              });
    if (parts.includes(undefined)) return undefined;
    return Array.isArray(value) ? `[${parts.join()}]` : `{${parts.join()}}`;
}

/** Codex CLI keeps the text of a number in an input, and hashes it in the wrapping of its JSON library. */
const exactNumber = (source: string | undefined) =>
    source &&
    JSON.stringify({
        '$serde_json::private::Number': source
            .replace('E', 'e')
            .replace(/e(?=\d)/, 'e+'),
    });
