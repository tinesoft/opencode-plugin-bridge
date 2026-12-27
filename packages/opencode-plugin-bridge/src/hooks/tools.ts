import { homedir } from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { record } from '../files.ts';
import { isRecord } from '../frontmatter.ts';
import { toolPrefix } from '../mcp.ts';
import type { HookFormat } from '../types.ts';
import type { Subject } from './match.ts';
import { hunksOf, readPatch, writePatch } from './patch.ts';

type Fields = Record<string, unknown>;

/** A server of an MCP tool: a plugin's by the name that it has there, or another. */
export interface RemoteServer {
    server: string;
    plugin?: string;
}

export interface RemoteTool extends RemoteServer {
    tool: string;
    /** Other names of its server, when that is in the place of another. */
    also?: RemoteServer[];
}

/** A tool call as opencode has it. */
export interface OwnCall {
    tool: string;
    input: unknown;
    /** For a tool of an MCP server. */
    remote?: RemoteTool;
}

/** The same call, or a part of it, in the words of a harness. */
export interface TheirCall extends Subject {
    /** An object, but for Copilot CLI's `apply_patch`. */
    input: unknown;
}

interface Tool {
    name: string;
    alias?: string;
    /** opencode's names of fields, and the harness's. Any other field keeps its name. */
    fields: Record<string, string>;
    /** Changes the values too. */
    to?: (input: Fields, directory: string) => Fields;
    from?: (input: Fields) => Fields;
}

const AGENTS: Record<string, string> = {
    general: 'general-purpose',
    explore: 'Explore',
};
/** Claude Code's names of the agents that opencode has too. */
export const agentName = (id: string): string =>
    (Object.hasOwn(AGENTS, id) ? AGENTS[id] : undefined) ?? id;
const ownAgent = (name: unknown) =>
    Object.entries(AGENTS).find(([, theirs]) => theirs === name)?.[0] ?? name;

/** opencode takes `~` as the home folder, and no other short form. */
export const expanded = (file: string) =>
    file.replace(/^~(?=\/|$)/, () => homedir());
const inHome = (field: string) => (input: Fields) =>
    typeof input[field] === 'string'
        ? { ...input, [field]: expanded(input[field]) }
        : input;
const absolute = (field: string) => (input: Fields, directory: string) =>
    typeof input[field] === 'string'
        ? {
              ...input,
              [field]: path.resolve(directory, expanded(input[field])),
          }
        : input;

/** Case doesn't count in either harness's `grep` with `-i`, and opencode has the opposite switch. */
const grepTo = ({ caseSensitive, ...input }: Fields): Fields =>
    caseSensitive === false ? { ...input, '-i': true } : input;
const grepFrom = ({ '-i': ignoresCase, ...input }: Fields): Fields =>
    ignoresCase === undefined
        ? input
        : { ...input, caseSensitive: ignoresCase !== true };

const CLAUDE: Record<string, Tool> = {
    shell: { name: 'Bash', fields: { background: 'run_in_background' } },
    read: {
        name: 'Read',
        fields: { path: 'file_path' },
        to: absolute('file_path'),
    },
    write: {
        name: 'Write',
        fields: { path: 'file_path' },
        to: absolute('file_path'),
    },
    edit: {
        name: 'Edit',
        fields: {
            path: 'file_path',
            oldString: 'old_string',
            newString: 'new_string',
            replaceAll: 'replace_all',
        },
        to: absolute('file_path'),
    },
    glob: { name: 'Glob', fields: {}, to: absolute('path') },
    grep: {
        name: 'Grep',
        fields: { include: 'glob', limit: 'head_limit' },
        to: (input, directory) => grepTo(absolute('path')(input, directory)),
        from: grepFrom,
    },
    webfetch: { name: 'WebFetch', fields: {} },
    websearch: { name: 'WebSearch', fields: {} },
    subagent: {
        name: 'Agent',
        alias: 'Task',
        fields: { agent: 'subagent_type' },
        to: (input) => ({
            ...input,
            subagent_type: agentName(String(input.subagent_type)),
        }),
        from: (input) => ({ ...input, agent: ownAgent(input.agent) }),
    },
    skill: { name: 'Skill', fields: { id: 'skill' } },
    question: {
        name: 'AskUserQuestion',
        fields: {},
        to: (input) => questions(input, 'multiple', 'multiSelect'),
        from: (input) => questions(input, 'multiSelect', 'multiple'),
    },
};

function questions(input: Fields, from: string, to: string): Fields {
    return Array.isArray(input.questions)
        ? {
              ...input,
              questions: input.questions.map((item) => {
                  const { [from]: value, ...rest } = record(item);
                  return value === undefined ? rest : { ...rest, [to]: value };
              }),
          }
        : input;
}

const COPILOT: Record<string, Tool> = {
    shell: { name: 'bash', fields: {} },
    read: {
        name: 'view',
        fields: {},
        to: ({ offset, limit, ...rest }) => {
            const input = inHome('path')(rest);
            if (offset === undefined && limit === undefined) return input;
            const start = Number(offset ?? 1);
            const end = limit === undefined ? -1 : start + Number(limit) - 1;
            return { ...input, view_range: [start, end] };
        },
        from: ({ view_range, ...input }) => {
            if (!Array.isArray(view_range)) return input;
            const [start, end] = view_range.map(Number);
            return {
                ...input,
                offset: start,
                ...(end === undefined || end < 0
                    ? {}
                    : { limit: end - (start ?? 1) + 1 }),
            };
        },
    },
    write: {
        name: 'create',
        fields: { content: 'file_text' },
        to: inHome('path'),
    },
    edit: {
        name: 'edit',
        fields: { oldString: 'old_str', newString: 'new_str' },
        to: inHome('path'),
    },
    glob: { name: 'glob', fields: { path: 'paths' }, to: inHome('paths') },
    grep: {
        name: 'grep',
        fields: { path: 'paths', include: 'glob', limit: 'head_limit' },
        to: (input) => grepTo(inHome('paths')(input)),
        from: grepFrom,
    },
    webfetch: { name: 'web_fetch', fields: {} },
    websearch: { name: 'web_search', fields: {} },
    subagent: {
        name: 'task',
        fields: { agent: 'agent_type' },
        to: (input) => ({
            ...input,
            agent_type: copilotAgentName(String(input.agent_type)),
        }),
        from: (input) => ({ ...input, agent: ownAgent(input.agent) }),
    },
    skill: { name: 'skill', fields: { id: 'skill' } },
    question: { name: 'ask_user', fields: {} },
};
/** Copilot CLI writes the one agent of these small. */
export const copilotAgentName = (id: string) =>
    id === 'explore' ? id : agentName(id);

/** What Copilot CLI calls its tools towards hooks of events that are spelt as in Claude Code. */
const PASCAL: Record<string, string> = {
    bash: 'Bash',
    view: 'Read',
    create: 'Write',
    edit: 'Edit',
    apply_patch: 'Edit',
    glob: 'Glob',
    grep: 'Grep',
    web_fetch: 'WebFetch',
    web_search: 'WebSearch',
    task: 'Agent',
};

function remoteName(
    format: HookFormat,
    { server, plugin }: RemoteServer,
    tool: string,
): string {
    if (format !== 'claude') return `${server}-${tool}`;
    const owner = plugin === undefined ? server : `plugin_${plugin}_${server}`;
    return `mcp__${toolPrefix(owner)}__${toolPrefix(tool)}`;
}

/**
 * Puts a call in the words of a harness. A patch becomes one call per change for Claude Code, which has
 * no such tool. Undefined for one that can't be read.
 */
export function toTheirs(
    call: OwnCall,
    format: HookFormat,
    directory: string,
): TheirCall[] | undefined {
    const { tool, input, remote } = call;
    if (remote) {
        const { tool: name, also = [] } = remote;
        return [
            {
                name: remoteName(format, remote, name),
                ...(also.length
                    ? { also: also.map((it) => remoteName(format, it, name)) }
                    : {}),
                input,
            },
        ];
    }
    if (tool === 'patch' && format === 'claude')
        return readPatch(String(record(input).patchText))?.map((part) => {
            const file_path = path.resolve(directory, expanded(part.file));
            return {
                name: part.name,
                input:
                    part.name === 'Write'
                        ? { file_path, content: part.after }
                        : {
                              file_path,
                              old_string: part.before,
                              new_string: part.after,
                          },
            };
        });
    const known = tableOf(format, tool);
    const theirs: TheirCall =
        tool === 'patch'
            ? {
                  name: 'apply_patch',
                  input: withHome(record(input).patchText),
              }
            : known
              ? {
                    name: known.name,
                    ...(known.alias ? { alias: known.alias } : {}),
                    input: isRecord(input)
                        ? convert(known, input, directory)
                        : input,
                }
              : { name: tool, input };
    if (format !== 'pascal') return [theirs];
    return [
        {
            ...theirs,
            name: PASCAL[theirs.name] ?? theirs.name,
            alias: theirs.name,
        },
    ];
}

/** A patch with the files in the home folder as opencode finds them. */
export const withHome = (patch: unknown) =>
    typeof patch === 'string'
        ? patch.replace(
              /^(\s*\*\*\* (?:(?:Add|Update|Delete) File|Move to): )(.*)$/gm,
              (_, header: string, file: string) =>
                  header + expanded(file.trim()),
          )
        : patch;

function tableOf(format: HookFormat, tool: string): Tool | undefined {
    const table = format === 'claude' ? CLAUDE : COPILOT;
    return Object.hasOwn(table, tool) ? table[tool] : undefined;
}

function convert({ fields, to }: Tool, input: Fields, directory: string) {
    const renamed = Object.fromEntries(
        Object.entries(input).map(([key, value]) => [
            fields[key] ?? key,
            value,
        ]),
    );
    return to ? to(renamed, directory) : renamed;
}

/** Why the input that a hook gave can't be used. */
export class Untranslatable extends Error {}

/**
 * The call with the input that a hook put in place of its part `index`, in opencode's words again. It
 * replaces the whole input, but for fields that only opencode has: a hook can't know those.
 */
export function withInput(
    call: OwnCall,
    format: HookFormat,
    directory: string,
    index: number,
    changed: unknown,
): unknown {
    const { tool, input, remote } = call;
    const before = toTheirs(call, format, directory)?.[index]?.input;
    if (isDeepStrictEqual(before, changed)) return input;
    if (tool === 'patch' && !remote)
        return {
            ...record(input),
            patchText:
                format === 'claude'
                    ? changedPatch(call, directory, index, changed)
                    : textOf(changed),
        };
    if (!isRecord(changed))
        throw new Untranslatable('its new input is not an object');
    const known = remote ? undefined : tableOf(format, tool);
    if (!known) return changed;
    const { fields, from } = known;
    const original = record(input);
    const theirs = record(before);
    const own = (key: string) =>
        Object.entries(fields).find(([, name]) => name === key)?.[0] ?? key;
    const renamed = Object.fromEntries(
        Object.entries(changed).map(([key, value]) => [own(key), value]),
    );
    const result = from ? from(renamed) : renamed;
    for (const [key, value] of Object.entries(original)) {
        const name = fields[key] ?? key;
        // What the hook left as it was keeps opencode's own form, such as a relative path.
        if (
            Object.hasOwn(changed, name) &&
            isDeepStrictEqual(changed[name], theirs[name])
        )
            result[key] = value;
        if (!Object.hasOwn(result, key) && ONLY_OWN[tool]?.includes(key))
            result[key] = value;
    }
    return result;
}

/** Fields of opencode's tools that the harnesses' tools don't have. */
const ONLY_OWN: Record<string, string[]> = {
    shell: ['workdir'],
    glob: ['hidden', 'limit'],
    grep: ['literal'],
    webfetch: ['format', 'timeout'],
    subagent: ['sessionID'],
};

function textOf(value: unknown): string {
    const text = isRecord(value) ? value.input : value;
    if (typeof text !== 'string')
        throw new Untranslatable('its new input is not a patch');
    return text;
}

function changedPatch(
    { input }: OwnCall,
    directory: string,
    index: number,
    changed: unknown,
): string {
    const parts = readPatch(String(record(input).patchText)) ?? [];
    const part = parts[index];
    const { file_path, old_string, new_string, content } = record(changed);
    const after = part?.name === 'Write' ? content : new_string;
    const before = part?.name === 'Write' ? '' : old_string;
    if (
        !part ||
        typeof file_path !== 'string' ||
        typeof before !== 'string' ||
        typeof after !== 'string' ||
        /[\r\n]/.test(file_path) ||
        // A file that is moved or deleted can't be told in Claude Code's words.
        parts.some(({ fixed }) => fixed)
    )
        throw new Untranslatable('its change does not fit into the patch');
    const same = path.resolve(directory, expanded(part.file)) === file_path;
    parts[index] = {
        ...part,
        file: same ? part.file : file_path,
        before,
        after,
    };
    return writePatch(parts);
}

/** The text of a tool's result, for the model. */
export const textIn = (content: unknown): string =>
    (Array.isArray(content) ? content : [{ type: 'text', text: content }])
        .filter(isRecord)
        .filter(({ type, text }) => type === 'text' && typeof text === 'string')
        .map(({ text }) => text)
        .join('\n');

/** A file before a call changed it. */
export interface Original {
    /** Undefined for one that can't be read. */
    text?: string;
    /** The change, as a unified diff of opencode. */
    diff?: string;
}

/** What Claude Code's tool of this name would have returned, as its hooks get it. */
export function toResponse(
    name: string,
    input: Fields,
    result: Fields,
    before?: Original,
): unknown {
    const text = textIn(result.content);
    const { output } = result;
    if (name === 'Bash')
        return {
            stdout: String(record(output).output ?? text),
            stderr: '',
            interrupted: false,
            isImage: false,
            noOutputExpected: false,
        };
    if (name === 'Read' && record(output).type === 'text') {
        const content = String(record(output).content ?? '');
        const lines = content === '' ? 0 : content.split('\n').length;
        return {
            type: 'text',
            file: {
                filePath: input.file_path,
                content,
                numLines: lines,
                startLine: Number(record(output).offset ?? 1),
                totalLines: lines,
            },
        };
    }
    if (name === 'Write')
        return {
            // An empty file counts as none.
            type: before && before.text !== '' ? 'update' : 'create',
            filePath: input.file_path,
            content: input.content,
            structuredPatch: before?.text ? hunksOf(before.diff) : [],
            originalFile: before?.text || null,
            userModified: false,
        };
    if (name === 'Edit')
        return {
            filePath: input.file_path,
            oldString: input.old_string,
            newString: input.new_string,
            originalFile: before?.text ?? null,
            structuredPatch: hunksOf(before?.diff),
            userModified: false,
            replaceAll: input.replace_all === true,
        };
    return name.startsWith('mcp__') ? (result.content ?? []) : text;
}
