// Adapted from claude-4-opencode (MIT, Copyright (c) 2026 Heretek-AI). See THIRD_PARTY_NOTICES.md.
import {
    isCollection,
    isPair,
    isScalar,
    parseDocument,
    visit,
    type Document,
} from 'yaml';
import type { Budget } from './budget.ts';

export interface Markdown {
    data: Record<string, unknown>;
    body: string;
    /** How the frontmatter was read: as YAML, as YAML once repaired, or line by line. */
    state: 'valid' | 'repaired' | 'broken';
}

// As in Claude Code, any white space may follow a fence, such as a no-break space.
const FENCE = /^---[^\S\n]*\n(?:([\s\S]*?)\r?\n)?---[^\S\n]*(?:\n|$)/;

/** For YAML that isn't gone through, whether it is valid or not. The message says why, after a file's name. */
export class Refused extends Error {
    /** It is known not to be valid either, so that a repair may still make it readable. */
    isInvalid = false;
}

/** What Codex CLI allows. A real file has a few levels. */
const MAX_DEPTH = 128;
const TOO_DEEP = 'is nested too deep';

/**
 * Parses YAML that anyone could have written. Throws when it isn't valid, and `Refused` when going through
 * it would take ages. `uniqueKeys` is checked here, since the parser compares each key with all others.
 */
export function parseYamlDocument(
    source: string,
    {
        uniqueKeys = true,
        ...options
    }: { uniqueKeys?: boolean; merge?: boolean; schema?: 'failsafe' } = {},
): Document.Parsed {
    const document = refusing(() =>
        parseDocument(source, {
            ...options,
            uniqueKeys: false,
            prettyErrors: false,
            logLevel: 'error',
        }),
    );
    const [error] = document.errors;
    if (isTooDeep(document.contents)) {
        const refused = new Refused(TOO_DEEP);
        refused.isInvalid = error !== undefined;
        throw refused;
    }
    if (error) throw error;
    if (uniqueKeys)
        visit(document, {
            Map: (_key, { items }) => {
                const keys = items.flatMap(({ key }) =>
                    // `.nan` is never the same as another one.
                    isScalar(key) && !Number.isNaN(key.value)
                        ? [key.value]
                        : [],
                );
                if (new Set(keys).size < keys.length)
                    throw new SyntaxError('a key is there twice');
            },
        });
    return document;
}

/** Nesting can be too deep for the parser itself, and aliases can stand for more than there is memory. */
function refusing<Value>(work: () => Value): Value {
    const { stackTraceLimit } = Error;
    try {
        // The parser makes an error for each mistake, and their stacks take most of the time.
        Error.stackTraceLimit = 0;
        return work();
    } catch (error) {
        if (error instanceof RangeError) throw new Refused(TOO_DEEP);
        if (
            error instanceof ReferenceError &&
            error.message.startsWith('Excessive alias count')
        )
            throw new Refused('has aliases that stand for too much');
        throw error;
    } finally {
        Error.stackTraceLimit = stackTraceLimit;
    }
}

/** A map that is the key of another one makes a value that takes ages when they are nested. */
function isTooDeep(contents: unknown): boolean {
    const left = [{ node: contents, depth: 1 }];
    for (let next = left.pop(); next; next = left.pop()) {
        const { node, depth } = next;
        if (!isCollection(node)) continue;
        if (depth > MAX_DEPTH) return true;
        for (const item of node.items as unknown[])
            for (const child of isPair(item) ? [item.key, item.value] : [item])
                left.push({ node: child, depth: depth + 1 });
    }
    return false;
}

/** The value of such YAML. */
export const parseYaml = (
    source: string,
    options?: Parameters<typeof parseYamlDocument>[1],
): unknown => {
    const document = parseYamlDocument(source, options);
    return refusing((): unknown => document.toJS());
};

/** Reads the text of a plugin's Markdown file with frontmatter. */
export function parseMarkdown(
    text: string,
    file: string,
    budget: Budget,
): Markdown {
    const source = text.replace(/^\uFEFF/, '');
    const match = FENCE.exec(source);
    if (!match)
        return {
            data: {},
            body: source,
            // It may be frontmatter that a harness does read, such as one that never ends.
            state: source.trimStart().startsWith('---') ? 'broken' : 'valid',
        };
    const frontmatter = match[1] ?? '';
    return {
        ...(budget.readYaml(file, frontmatter, () =>
            parseFrontmatter(frontmatter),
        ) ?? { data: parseLoose(frontmatter), state: 'broken' as const }),
        body: source.slice(match[0].length),
    };
}

function parseFrontmatter(source: string): Omit<Markdown, 'body'> {
    // Plugin authors routinely write values YAML rejects, such as an unquoted description
    // containing ": ". The harnesses still load those files.
    const attempts = [
        ['valid', () => parseYaml(source, { merge: true })],
        [
            'repaired',
            () => parseYaml(repair(source), { merge: true, uniqueKeys: false }),
        ],
    ] as const;
    let refused: Refused | undefined;
    for (const [state, attempt] of attempts)
        try {
            if (state === 'repaired' && BEYOND_REPAIR.test(source)) break;
            const value: unknown = attempt();
            // Some YAML readers take a quoted merge key for a merge too.
            if (isRecord(value) && Object.hasOwn(value, '<<')) break;
            if (isRecord(value)) return { data: value, state };
            if (value === null || value === undefined)
                return { data: {}, state };
        } catch (error) {
            if (error instanceof Refused) {
                refused = error;
                if (!error.isInvalid) break;
            }
            // The next attempt is more tolerant.
        }
    if (refused) throw refused;
    return { data: parseLoose(source), state: 'broken' };
}

/** An anchor, a tag, a merge, a `? key` or a key with an escape, which `repair` would take for text. */
const BEYOND_REPAIR =
    /^(?:\?\s|["']?<<["']?\s*:|"[^"\n]*\\)|(?::[ \t]|^[^\S\n\r\u2028\u2029]*-[ \t]|^)[ \t]*(?:&\w|![\s\w!<])/m;

/** Quotes each text that YAML would reject, together with the lines it goes on for. */
function repair(source: string): string {
    const lines: string[] = [];
    let open: { key: string; text: string } | undefined;
    /** Quotes the last text once all of it is there: doing so line by line takes ages for a long one. */
    let at = 0;
    const close = () => {
        if (open) lines[at] = quoted(open);
        open = undefined;
    };
    for (const line of source.split(/\r?\n/)) {
        const [, key, value = ''] =
            /^("[\w-]+"|'[\w-]+'|[\w-]+)[ \t]*:(?:[ \t](.*))?$/.exec(line) ??
            [];
        if (key !== undefined) {
            close();
            const text = value.trim();
            // An empty value, a list or a block can go on in the next lines.
            open = /^(?:[[{|>#].*)?$/.test(text) ? undefined : { key, text };
            at = lines.length;
            lines.push(open ? '' : line);
        } else if (open && line.trim()) {
            open.text += ` ${line.trim()}`;
            // It takes the place of an empty line before it.
            at = lines.length - 1;
        } else lines.push(line);
    }
    close();
    return lines.join('\n');
}

function quoted({ key, text }: { key: string; text: string }): string {
    try {
        parseYaml(`${key}: ${text}`);
        return `${key}: ${text}`;
    } catch (error) {
        if (error instanceof Refused && !error.isInvalid) throw error;
        return `${key}: ${JSON.stringify(text)}`;
    }
}

const SWITCHES = ['disable-model-invocation', 'user-invocable'];

function parseLoose(source: string): Record<string, unknown> {
    const data: Record<string, unknown> = {};
    for (const line of source.split(/\r?\n/)) {
        const match = /^([A-Za-z0-9_-]+):(.*)$/s.exec(line);
        if (!match?.[1]) continue;
        const text = (match[2] ?? '').trimStart();
        const raw = text.trimEnd();
        const value = /^(["'])(.*)\1$/s.exec(raw)?.[2] ?? raw;
        // What has line breaks of its own counts only for a switch, and doesn't undo an earlier one.
        if (
            /[\r\u2028\u2029]/.test(text) &&
            (Object.hasOwn(data, match[1]) ||
                !SWITCHES.includes(match[1]) ||
                asBoolean(value) === undefined)
        )
            continue;
        data[match[1]] = value;
    }
    return data;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function asString(value: unknown): string | undefined {
    if (typeof value === 'string') return value.trim() || undefined;
    if (typeof value === 'number' || typeof value === 'boolean')
        return String(value);
    return undefined;
}

export function asBoolean(value: unknown): boolean | undefined {
    if (typeof value === 'boolean') return value;
    if (typeof value !== 'string') return undefined;
    const normalized = value.trim().toLowerCase();
    if (['true', 'yes', 'on', '1'].includes(normalized)) return true;
    if (['false', 'no', 'off', '0'].includes(normalized)) return false;
    return undefined;
}
