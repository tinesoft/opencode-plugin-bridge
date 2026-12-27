// Adapted from claude-4-opencode (MIT, Copyright (c) 2026 Heretek-AI). See THIRD_PARTY_NOTICES.md.
import { isScalar, parseDocument, visit, type Document } from 'yaml';

export interface Markdown {
    data: Record<string, unknown>;
    body: string;
    /** How the frontmatter was read: as YAML, as YAML once repaired, or line by line. */
    state: 'valid' | 'repaired' | 'broken';
}

// As in Claude Code, any white space may follow a fence, such as a no-break space.
const FENCE = /^---[^\S\n]*\n(?:([\s\S]*?)\r?\n)?---[^\S\n]*(?:\n|$)/;

/** What Codex CLI allows. A real file has a few levels, and the parser takes ages for thousands. */
const MAX_DEPTH = 128;
const DEEP_LINE = new RegExp(`^(?:[ \\t]*[?-][ \\t]){${MAX_DEPTH}}`, 'm');

/**
 * Parses YAML that anyone could have written, in good time. Throws when it isn't valid. `uniqueKeys` is
 * checked here, since the parser compares each key with all others.
 */
export function parseYamlDocument(
    source: string,
    {
        uniqueKeys = true,
        ...options
    }: { uniqueKeys?: boolean; merge?: boolean; schema?: 'failsafe' } = {},
): Document.Parsed {
    let depth = 0;
    for (const sign of source)
        if (sign === '[' || sign === '{') {
            if (++depth > MAX_DEPTH) throw new RangeError('nested too deep');
        } else if ((sign === ']' || sign === '}') && depth) depth--;
    if (DEEP_LINE.test(source)) throw new RangeError('nested too deep');
    const document = parseDocument(source, {
        ...options,
        uniqueKeys: false,
        prettyErrors: false,
        logLevel: 'error',
    });
    const [error] = document.errors;
    if (error) throw error;
    if (uniqueKeys)
        visit(document, {
            Map: (_key, { items }) => {
                const keys = items.flatMap(({ key }) =>
                    isScalar(key) ? [key.value] : [],
                );
                if (new Set(keys).size < keys.length)
                    throw new SyntaxError('a key is there twice');
            },
        });
    return document;
}

/** The value of such YAML. */
export const parseYaml = (
    source: string,
    options?: Parameters<typeof parseYamlDocument>[1],
): unknown => parseYamlDocument(source, options).toJS();

export function parseMarkdown(text: string): Markdown {
    const source = text.replace(/^\uFEFF/, '');
    const match = FENCE.exec(source);
    if (!match)
        return {
            data: {},
            body: source,
            // It may be frontmatter that a harness does read, such as one that never ends.
            state: source.trimStart().startsWith('---') ? 'broken' : 'valid',
        };
    return {
        ...parseFrontmatter(match[1] ?? ''),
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
    for (const [state, attempt] of attempts)
        try {
            if (state === 'repaired' && BEYOND_REPAIR.test(source)) break;
            const value: unknown = attempt();
            // Some YAML readers take a quoted merge key for a merge too.
            if (isRecord(value) && Object.hasOwn(value, '<<')) break;
            if (isRecord(value)) return { data: value, state };
            if (value === null || value === undefined)
                return { data: {}, state };
        } catch {
            // The next attempt is more tolerant.
        }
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
    } catch {
        return `${key}: ${JSON.stringify(text)}`;
    }
}

function parseLoose(source: string): Record<string, unknown> {
    const data: Record<string, unknown> = {};
    for (const line of source.split(/\r?\n/)) {
        const match = /^([A-Za-z0-9_-]+):(.*)$/.exec(line);
        if (!match?.[1]) continue;
        const raw = (match[2] ?? '').trim();
        const quoted = /^(["'])(.*)\1$/.exec(raw);
        data[match[1]] = quoted ? quoted[2] : raw;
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
