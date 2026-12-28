import { isDeepStrictEqual } from 'node:util';
import { record } from '../files.ts';
import { isRecord } from '../frontmatter.ts';
import { toolPrefix } from '../mcp.ts';
import type { Subject } from './match.ts';
import { readPatch, writePatch, type PatchPart } from './patch.ts';
import {
    expanded,
    textIn,
    Untranslatable,
    withHome,
    type OwnCall,
    type RemoteServer,
} from './tools.ts';

type Fields = Record<string, unknown>;

/** A tool call in the words of Codex CLI. A tool that it doesn't have keeps its name. */
export interface CodexCall extends Subject {
    input: unknown;
}

const PATCH = 'apply_patch';
/** opencode's names of fields, and Codex CLI's. */
const SPAWN: Record<string, string> = {
    agent: 'agent_type',
    prompt: 'message',
};

const renamed = (input: Fields, names: [string, string][]): Fields => {
    const known = Object.fromEntries(names);
    return Object.fromEntries(
        Object.entries(input).map(([name, value]) => [
            known[name] ?? name,
            value,
        ]),
    );
};

export function toCodex({ tool, input, remote }: OwnCall): CodexCall {
    if (remote) {
        const nameOf = ({ server }: RemoteServer) =>
            `mcp__${toolPrefix(server)}__${toolPrefix(remote.tool)}`;
        const { also = [] } = remote;
        return {
            name: nameOf(remote),
            ...(also.length ? { also: also.map(nameOf) } : {}),
            input,
        };
    }
    const fields = record(input);
    if (tool === 'shell')
        return { name: 'Bash', input: { command: fields.command } };
    const patch = patchOf(tool, fields);
    if (patch !== undefined)
        return {
            name: PATCH,
            also: ['Write', 'Edit'],
            input: { command: patch },
        };
    if (tool === 'subagent')
        return {
            name: 'spawn_agent',
            also: ['Agent'],
            input: renamed(fields, Object.entries(SPAWN)),
        };
    return { name: tool, input };
}

/** Codex CLI changes files by patches only. */
function patchOf(tool: string, input: Fields): unknown {
    if (tool === 'patch') return withHome(input.patchText);
    if (tool !== 'write' && tool !== 'edit') return undefined;
    const isNew = tool === 'write';
    const part: PatchPart = {
        name: isNew ? 'Write' : 'Edit',
        file: expanded(String(input.path)),
        before: isNew ? '' : String(input.oldString),
        after: String(isNew ? input.content : input.newString),
        fixed: false,
    };
    return writePatch([part]);
}

/** The input of opencode's tool for the one that a hook gave in its place. */
export function fromCodex(call: OwnCall, changed: unknown): unknown {
    const { tool, input, remote } = call;
    const { name, input: before } = toCodex(call);
    if (isDeepStrictEqual(before, changed)) return input;
    if (!remote && (name === 'Bash' || name === PATCH)) {
        const { command } = record(changed);
        if (typeof command !== 'string')
            throw new Untranslatable(
                'hook returned updatedInput without string field `command`',
            );
        const own = record(input);
        if (tool === 'shell') return { ...own, command };
        if (command === record(before).command) return input;
        return tool === 'patch'
            ? { ...own, patchText: command }
            : { ...own, ...changeIn(tool, command) };
    }
    if (!isRecord(changed))
        throw new Untranslatable('the new input of a hook is not an object');
    return !remote && tool === 'subagent'
        ? renamed(
              changed,
              Object.entries(SPAWN).map(([own, theirs]) => [theirs, own]),
          )
        : changed;
}

/** The one change of a patch, as opencode's `write` or `edit` makes it. */
function changeIn(tool: string, patch: string): Fields {
    const parts = readPatch(patch) ?? [];
    const [part] = parts;
    if (
        !part ||
        parts.length > 1 ||
        part.fixed ||
        part.name !== (tool === 'write' ? 'Write' : 'Edit')
    )
        throw new Untranslatable(
            `the patch of a hook does not fit into opencode's tool ${tool}`,
        );
    const { file: path, before, after } = part;
    return tool === 'write'
        ? { path, content: after }
        : { path, oldString: before, newString: after };
}

/** What Codex CLI's hooks get as the result of a tool. */
export function codexResponse(call: OwnCall, result: Fields): unknown {
    const { content, output } = result;
    if (call.remote) return { content: content ?? [] };
    return call.tool === 'shell'
        ? String(record(output).output ?? textIn(content))
        : textIn(content);
}
