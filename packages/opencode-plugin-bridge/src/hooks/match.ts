import path from 'node:path';
import type { HookFormat } from '../types.ts';

/** What a matcher is compared with: a tool as its harness calls it, or a word such as `startup`. */
export interface Subject {
    name: string;
    /** Another name that counts, such as the old one of a tool. */
    alias?: string;
}

/** Whether a hook's matcher covers a subject, by the rules of its harness. */
export function matchesSubject(
    format: HookFormat,
    matcher: string | undefined,
    { name, alias = name }: Subject,
): boolean {
    if (matcher === undefined) return true;
    if (format === 'claude') {
        if (matcher === '' || matcher === '*') return true;
        const names = [name, alias];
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
    return toRegExp(`^(?:${matcher})$`)?.test(name) ?? false;
}

function toRegExp(source: string): RegExp | undefined {
    try {
        return new RegExp(source);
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
    { name, alias, input }: ClaudeCall,
    { directory, home }: { directory: string; home: string },
): boolean {
    const [, tool = '', part = ''] =
        /^([^()]+)(?:\((.*)\))?$/s.exec(rule) ?? [];
    if (!tool || (tool !== name && tool !== alias)) return false;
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
    if (!found) return false;
    const pattern = glob(rule);
    if (found.commands.some((command) => pattern.test(command))) return true;
    // What such a command does can't be known, unless the rule only names the program.
    const isNameOnly = /^\S+?(\s\*|:\*)?$/.test(rule.trim());
    return found.unclear && !isNameOnly;
}

const KEYWORDS = new Set(
    '! { if then else elif while until do time command nohup exec builtin'.split(
        ' ',
    ),
);
/** Programs that start the one after them, with the options of theirs that take a value. */
const WRAPPERS: Record<string, string> = {
    env: 'uCS',
    sudo: 'ugpCDhrtT',
    nice: 'n',
    timeout: 'sk',
    xargs: 'InPLsdaE',
    stdbuf: 'ioe',
};

/** The program and arguments of a command, without what only leads up to them. */
function withoutLead(words: string[]): string[] {
    let rest = words;
    for (;;) {
        const [word = ''] = rest;
        const options = Object.hasOwn(WRAPPERS, word)
            ? WRAPPERS[word]
            : undefined;
        if (options !== undefined) {
            let at = 1;
            for (; at < rest.length; at++) {
                const item = rest[at] ?? '';
                if (item.startsWith('-')) {
                    if (item.length === 2 && options.includes(item[1] ?? ''))
                        at++;
                } else if (!/^(\d[\d.]*[smhd]?|\w+=.*)$/s.test(item)) break;
            }
            rest = rest.slice(at);
        } else if (KEYWORDS.has(word) || /^[A-Za-z_]\w*\+?=/.test(word))
            rest = rest.slice(1);
        else return rest;
    }
}

interface Commands {
    commands: string[];
    /** True when a part is only known once it runs, such as `$(date)`. */
    unclear: boolean;
}

/** Splits a shell line into the commands it runs. Undefined for one that can't be split. */
export function commandsOf(line: string, depth = 0): Commands | undefined {
    if (depth > 20) return undefined;
    const commands: string[] = [];
    let unclear = false;
    let words: string[] = [];
    let word: string | undefined;
    /** The next word is a file, not an argument. */
    let toFile = false;
    let at = 0;

    const endWord = () => {
        if (word !== undefined && !toFile) words.push(word);
        if (word !== undefined) toFile = false;
        word = undefined;
    };
    const endCommand = () => {
        endWord();
        toFile = false;
        const rest = withoutLead(words);
        if (rest.length) commands.push(rest.join(' '));
        if (rest[0]?.startsWith('$')) unclear = true;
        words = [];
    };
    const inner = (text: string): boolean => {
        const found = commandsOf(text, depth + 1);
        if (!found) return false;
        commands.push(...found.commands);
        unclear = true;
        return true;
    };
    /** Goes past `$(...)`, backticks or a variable. False when it has no end. */
    const expansion = (): boolean => {
        const start = at;
        if (line[at] === '`') {
            const end = closingTick(line, at + 1);
            if (end < 0 || !inner(line.slice(at + 1, end))) return false;
            at = end + 1;
        } else if (line.startsWith('$((', at)) {
            const end = line.indexOf('))', at);
            if (end < 0) return false;
            at = end + 2;
        } else if (line.startsWith('$(', at)) {
            const end = closing(line, at + 2);
            if (end < 0 || !inner(line.slice(at + 2, end))) return false;
            at = end + 1;
        } else if (line.startsWith('${', at)) {
            const end = line.indexOf('}', at);
            if (end < 0) return false;
            at = end + 1;
        } else at++;
        word = (word ?? '') + line.slice(start, at);
        return true;
    };

    while (at < line.length) {
        const char = line[at] ?? '';
        if (char === '\\') {
            if (line[at + 1] !== '\n')
                word = (word ?? '') + (line[at + 1] ?? '');
            at += 2;
        } else if (char === "'") {
            const end = line.indexOf("'", at + 1);
            if (end < 0) return undefined;
            word = (word ?? '') + line.slice(at + 1, end);
            at = end + 1;
        } else if (char === '"') {
            word ??= '';
            for (at++; line[at] !== '"'; ) {
                if (at >= line.length) return undefined;
                if (line[at] === '\\') {
                    word += line[at + 1] ?? '';
                    at += 2;
                } else if (line[at] === '`' || line[at] === '$') {
                    if (!expansion()) return undefined;
                } else word += line[at++];
            }
            at++;
        } else if (char === '`' || char === '$') {
            if (!expansion()) return undefined;
        } else if (/[<>]/.test(char) && line[at + 1] === '(') {
            const end = closing(line, at + 2);
            if (end < 0 || !inner(line.slice(at + 2, end))) return undefined;
            word = (word ?? '') + line.slice(at, end + 1);
            at = end + 1;
        } else if (/[<>]/.test(char)) {
            // `2>` names a stream, not an argument.
            if (word !== undefined && /^\d+$/.test(word)) word = undefined;
            endWord();
            while (/[<>&|-]/.test(line[at] ?? '')) at++;
            toFile = true;
        } else if (char === '&' && line[at + 1] === '>') {
            endWord();
            at++;
        } else if (char === '#' && word === undefined) {
            while (at < line.length && line[at] !== '\n') at++;
        } else if (/[\n;&|()]/.test(char)) {
            endCommand();
            at++;
        } else if (/\s/.test(char)) {
            endWord();
            at++;
        } else {
            word = (word ?? '') + char;
            at++;
        }
    }
    endCommand();
    return { commands, unclear };
}

/** Where the parenthesis opened before `from` closes, quotes skipped. -1 when it doesn't. */
function closing(line: string, from: number): number {
    let open = 1;
    for (let at = from; at < line.length; at++) {
        const char = line[at];
        if (char === '\\') at++;
        else if (char === "'" || char === '"') {
            const end = quoteEnd(line, at);
            if (end < 0) return -1;
            at = end;
        } else if (char === '(') open++;
        else if (char === ')' && --open === 0) return at;
    }
    return -1;
}

function quoteEnd(line: string, from: number): number {
    const quote = line[from];
    for (let at = from + 1; at < line.length; at++) {
        if (line[at] === '\\' && quote === '"') at++;
        else if (line[at] === quote) return at;
    }
    return -1;
}

function closingTick(line: string, from: number): number {
    for (let at = from; at < line.length; at++) {
        if (line[at] === '\\') at++;
        else if (line[at] === '`') return at;
    }
    return -1;
}

/** A file pattern as in `.gitignore`: without a slash it counts in any folder, else from the project's. */
function coversFile(
    rule: string,
    file: string,
    directory: string,
    home: string,
): boolean {
    const slashes = (text: string) => text.replaceAll('\\', '/');
    const target = slashes(path.resolve(directory, file));
    const pattern = rule.replace(/^\.\//, '/').replace(/\/$/, '');
    const source = (text: string) =>
        text
            .replace(/[.+^${}()|[\]\\]/g, '\\$&')
            .replace(/\*\*\/|\*\*|\*|\?/g, (item) =>
                item === '**/'
                    ? '(?:.*/)?'
                    : item === '**'
                      ? '.*'
                      : item === '*'
                        ? '[^/]*'
                        : '[^/]',
            );
    const covers = (base: string, text: string) =>
        new RegExp(`^${base}${source(text)}(?:/.*)?$`, 'i').test(target);
    if (pattern.startsWith('//')) return covers('', pattern.slice(1));
    if (pattern.startsWith('~/'))
        return covers(source(slashes(home)), pattern.slice(1));
    return pattern.includes('/')
        ? covers(source(slashes(directory)), `/${pattern.replace(/^\//, '')}`)
        : covers('(?:.*/)', pattern);
}
