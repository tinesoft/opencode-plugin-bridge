// Adapted from claude-4-opencode (MIT, Copyright (c) 2026 Heretek-AI). See THIRD_PARTY_NOTICES.md.
import { parse } from 'yaml';

export interface Markdown {
    data: Record<string, unknown>;
    body: string;
    /** How the frontmatter was read: as YAML, as YAML once repaired, or line by line. */
    state: 'valid' | 'repaired' | 'broken';
}

// As in Claude Code, any white space may follow a fence, such as a no-break space.
const FENCE = /^---[^\S\n]*\n(?:([\s\S]*?)\r?\n)?---[^\S\n]*(?:\n|$)/;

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
        ['valid', () => parse(source, { merge: true })],
        [
            'repaired',
            () => parse(repair(source), { merge: true, uniqueKeys: false }),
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
    /^(?:\?\s|["']?<<["']?\s*:|"[^"\n]*\\)|(?::[ \t]|^\s*-[ \t]|^)[ \t]*(?:&\w|![\s\w!<])/m;

/** Quotes each text that YAML would reject, together with the lines it goes on for. */
function repair(source: string): string {
    const lines: string[] = [];
    let open: { key: string; text: string } | undefined;
    for (const line of source.split(/\r?\n/)) {
        const [, key, value = ''] =
            /^("[\w-]+"|'[\w-]+'|[\w-]+)[ \t]*:(?:[ \t]+(.*))?$/.exec(line) ??
            [];
        if (key !== undefined) {
            const text = value.trim();
            // An empty value, a list or a block can go on in the next lines.
            open = /^(?:[[{|>#].*)?$/.test(text) ? undefined : { key, text };
            lines.push(open ? quoted(open) : line);
        } else if (open && line.trim()) {
            open.text += ` ${line.trim()}`;
            lines[lines.length - 1] = quoted(open);
        } else lines.push(line);
    }
    return lines.join('\n');
}

function quoted({ key, text }: { key: string; text: string }): string {
    try {
        parse(`${key}: ${text}`);
        return `${key}: ${text}`;
    } catch {
        return `${key}: ${JSON.stringify(text)}`;
    }
}

function parseLoose(source: string): Record<string, unknown> {
    const data: Record<string, unknown> = {};
    for (const line of source.split(/\r?\n/)) {
        const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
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
