import { isAlias, isMap, isScalar, type Document } from 'yaml';
import type { Budget } from './budget.ts';
import {
    parseYaml,
    parseYamlDocument,
    Refused,
    REFUSED,
} from './frontmatter.ts';

/** What Codex CLI reads of a SKILL.md. It ignores every other field. */
export interface CodexSkillText {
    name: string;
    description: string;
    body: string;
}

// As in Codex CLI, a byte order mark is no white space.
const FENCE = /^[^\S\uFEFF]*---[^\S\uFEFF]*$/;

/**
 * Reads a SKILL.md by the rules of Codex CLI, which are stricter than those of the other harnesses in what
 * a field may hold, and repair other faults. Returns why Codex CLI doesn't take it, if so.
 */
export function readCodexSkill(
    text: string,
    budget: Budget,
): CodexSkillText | string {
    const lines = text.split('\n');
    const end = lines.findIndex((line, index) => index > 0 && FENCE.test(line));
    if (!FENCE.test(lines[0] ?? '') || end < 2)
        return 'skill has no frontmatter';
    const source = lines
        .slice(1, end)
        .map((line) => line.replace(/\r$/, ''))
        .join('\n');
    const refused = `skill is left out, since ${REFUSED}`;
    if (!budget.allowsYaml(source.length)) return refused;
    let fields: ReturnType<typeof readFields>;
    try {
        fields = readFields(source) ?? readFields(repair(source));
    } catch (error) {
        if (error instanceof Refused) return refused;
        throw error;
    }
    if (!fields) return 'skill has frontmatter that is not valid';
    const { name = '', description = '' } = fields;
    return { name, description, body: lines.slice(end + 1).join('\n') };
}

/** Undefined for no YAML, a field that isn't a text, and one that is there twice. */
function readFields(
    source: string,
): { name?: string; description?: string } | undefined {
    try {
        // Every value is a text as it is written, such as `1.50`. Codex CLI lets unknown fields repeat.
        const document = parseYamlDocument(source, {
            schema: 'failsafe',
            uniqueKeys: false,
        });
        const { name, description, metadata } = pick(
            document,
            document.contents,
            ['name', 'description', 'metadata'],
        );
        if (!isNothing(metadata))
            textOf(
                pick(document, metadata, ['short-description'])[
                    'short-description'
                ],
            );
        return { name: textOf(name), description: textOf(description) };
    } catch (error) {
        if (error instanceof Refused && !error.isInvalid) throw error;
        return undefined;
    }
}

/** The nodes of some fields. Throws when there is no map, or when one of them is there twice. */
function pick<Name extends string>(
    document: Document,
    node: unknown,
    names: Name[],
): Partial<Record<Name, unknown>> {
    if (!isMap(node)) throw new TypeError('no map');
    const found: Partial<Record<Name, unknown>> = {};
    for (const { key, value } of node.items) {
        const name = names.find((item) => isScalar(key) && key.value === item);
        if (!name) continue;
        if (Object.hasOwn(found, name)) throw new TypeError('twice');
        found[name] = isAlias(value) ? value.resolve(document) : value;
    }
    return found;
}

const isNothing = (node: unknown) =>
    node === undefined ||
    node === null ||
    (isScalar(node) &&
        (node.type === undefined || node.type === 'PLAIN') &&
        /^(?:|~|null|Null|NULL)$/.test(String(node.value ?? '')));

/** Throws for a list or a map. */
function textOf(node: unknown): string | undefined {
    if (isNothing(node)) return undefined;
    if (!isScalar(node)) throw new TypeError('no text');
    return String(node.value).split(/\s+/).filter(Boolean).join(' ');
}

/** Quotes what authors often leave bare, line by line, such as `description: Use when: asked`. */
function repair(source: string): string {
    /** How far the key of a block of text is indented. Its lines stay as they are. */
    let block: number | undefined;
    const repaired = source.split('\n').map((line) => {
        const indent = line.length - line.replace(/^ +/, '').length;
        if (block !== undefined && (!line.trim() || indent > block))
            return line;
        block = undefined;
        const colon = line.indexOf(':');
        const value = line.slice(colon + 1);
        if (colon < 0 || !line.slice(0, colon).trim() || /^\S/.test(value))
            return line;
        const text = value.trimStart();
        const hash = text.search(/(?<!\S)#/);
        const scalar = (hash < 0 ? text : text.slice(0, hash)).trimEnd();
        if (/^[|>]/.test(scalar)) block = indent;
        if (/^(?:$|[|>'"])/.test(scalar)) return line;
        if (!/:\s/.test(scalar) && !(/^[[{@`]/.test(scalar) && !isYaml(scalar)))
            return line;
        const before = line.slice(0, line.length - text.length);
        const quoted = `'${scalar.replaceAll("'", "''")}'`;
        return before + quoted + text.slice(scalar.length);
    });
    return repaired.join('\n');
}

function isYaml(text: string): boolean {
    try {
        parseYaml(text);
        return true;
    } catch (error) {
        if (error instanceof Refused && !error.isInvalid) throw error;
        return false;
    }
}
