import path from 'node:path';
import type { HookFormat } from '../types.ts';
import { commandsOf } from './shell-lines.ts';

/** What a matcher is compared with: a tool as its harness calls it, or a word such as `startup`. */
export interface Subject {
    name: string;
    /** Another name that counts, such as the old one of a tool. */
    alias?: string;
    /** More names, of an MCP tool whose server is in the place of another. */
    also?: string[];
}

/** Whether a hook's matcher covers a subject, by the rules of its harness. */
export function matchesSubject(
    format: HookFormat,
    matcher: string | undefined,
    { name, alias = name, also = [] }: Subject,
): boolean {
    if (matcher === undefined) return true;
    if (format === 'claude') {
        if (matcher === '' || matcher === '*') return true;
        const names = [name, alias, ...also];
        if (/^[\w\- ,|]+$/.test(matcher))
            return matcher
                .split(/[,|]/)
                .some((item) => names.includes(item.trim()));
        const pattern = toRegExp(matcher);
        return names.some((item) => pattern?.test(item));
    }
    if (format === 'pascal') {
        if (/^\**$/.test(matcher)) return true;
        // Its own name for the tool only counts when it is written out.
        if (matcher.split('|').includes(alias)) return true;
    }
    const pattern = toRegExp(`^(?:${matcher})$`);
    return [name, ...also].some((item) => pattern?.test(item));
}

function toRegExp(source: string, flags?: string): RegExp | undefined {
    try {
        return new RegExp(source, flags);
    } catch {
        // As in both CLIs, the hook then never runs.
        return undefined;
    }
}

/** A tool call in Claude Code's words. */
export interface ClaudeCall extends Subject {
    input: Record<string, unknown>;
}

/**
 * Whether Claude Code's `if` field covers a call. It is a permission rule, but not all kinds of rules
 * work there: what the CLI ignores never matches here either.
 */
export function matchesRule(
    rule: string,
    { name, alias = name, also = [], input }: ClaudeCall,
    { directory, home }: { directory: string; home: string },
): boolean {
    const [, tool = '', part = ''] =
        /^([^()]+)(?:\((.*)\))?$/s.exec(rule) ?? [];
    if (!tool || ![name, alias, ...also].includes(tool)) return false;
    if (part === '' || part === '*') return true;
    if (name === 'Bash') return coversCommand(part, String(input.command));
    if (['Read', 'Edit', 'Write', 'NotebookEdit'].includes(name))
        return coversFile(
            part,
            String(input.file_path ?? input.notebook_path),
            directory,
            home,
        );
    if (name === 'Glob' || name === 'Grep')
        return glob(part).test(String(input.pattern));
    return false;
}

/** `*` is any text. A final ` *` or `:*` may stand for nothing. */
function glob(pattern: string): RegExp {
    const source = pattern
        .trim()
        .replace(/:\*$/, ' *')
        .replace(/\s+/g, ' ')
        .replace(/[.+^${}()|[\]\\?]/g, '\\$&')
        .replaceAll('*', '.*')
        .replace(/ \.\*$/, '( .*)?');
    return new RegExp(`^${source}$`, 's');
}

/** Any of the commands that a line runs can match, also one inside another. */
function coversCommand(rule: string, line: string): boolean {
    const found = commandsOf(line);
    if (!found) return true;
    const pattern = glob(rule);
    if (found.commands.some((command) => pattern.test(command))) return true;
    // What such a command does can't be known, unless the rule only names the program.
    const isNameOnly = /^[^\s*]+(\s\*|:\*|\*)$/.test(rule.trim());
    return found.unclear && !isNameOnly;
}

/** A file pattern as in `.gitignore`: without a slash it counts in any folder, else from the project's. */
function coversFile(
    rule: string,
    file: string,
    directory: string,
    home: string,
): boolean {
    // A drive of Windows is a folder in rules: `C:\x` is `/c/x`.
    const slashes = (text: string) =>
        text.replaceAll('\\', '/').replace(/^\/?([a-z]):(?=\/|$)/i, '/$1');
    const target = slashes(path.resolve(directory, file));
    const plain = (text: string) =>
        slashes(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const covers = (base: string, pattern: string) =>
        toRegExp(`^${base}${fileSource(pattern)}(?:/.*)?$`, 'i')?.test(
            target,
        ) ?? true;
    // There, a rule can also be written as a path. What its `\` means is unclear, so either will do.
    if (process.platform === 'win32' && /^[a-z]:[\\/]/i.test(rule))
        return [rule, slashes(rule).slice(1)].some((item) =>
            coversFile(`//${item}`, file, directory, home),
        );
    const isRoot = rule.startsWith('//');
    const pattern = rule
        .replace(/^\.\//, '/')
        .replace(/\/+/g, '/')
        .replace(/\/$/, '');
    if (isRoot)
        return covers('', pattern.replace(/^\/([a-z]):(?=\/|$)/i, '/$1'));
    if (pattern.startsWith('~/')) return covers(plain(home), pattern.slice(1));
    // Also in any folder, and outside the project too.
    const [, rest = pattern] = /^\*\*?\/(.*)$/s.exec(pattern) ?? [];
    return rest !== pattern || !pattern.includes('/')
        ? covers('(?:.*/)', rest)
        : covers(plain(directory), `/${pattern.replace(/^\//, '')}`);
}

/** The source of a regular expression for a pattern of files. */
const fileSource = (pattern: string) =>
    pattern.replace(
        /\\(.)|\[([!^]?)([^\]]+)\]|\/\*\*$|\*\*\/|\*\*|[*?]|[.+^${}()|[\]\\]/gs,
        (found, escaped?: string, not?: string, set?: string) => {
            if (escaped !== undefined)
                return escaped.replace(/[^\w\s]/, '\\$&');
            if (set !== undefined)
                return `[${not ? '^/' : ''}${set.replace(/[\\[]/g, '\\$&')}]`;
            const known: Record<string, string> = {
                '/**': '(?:/.*)?',
                '**/': '(?:.*/)?',
                '**': '.*',
                '*': '[^/]*',
                '?': '[^/]',
            };
            return known[found] ?? `\\${found}`;
        },
    );
