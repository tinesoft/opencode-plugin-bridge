// Adapted from claude-4-opencode (MIT, Copyright (c) 2026 Heretek-AI). See THIRD_PARTY_NOTICES.md.
import { execFile } from 'node:child_process';

export type Shell = 'bash' | 'powershell';

export interface RenderOptions {
    /** Names for `$name` placeholders, from the `arguments` frontmatter. */
    names?: string[];
    /** Runs one embedded shell command. Left out, embedded commands stay as text. */
    run?: (command: string) => Promise<string>;
    shell?: Shell;
}

/** Splits an argument string the way a shell would, honouring quotes. */
export function parseArguments(input: string): string[] {
    const result: string[] = [];
    let current = '';
    let quote: string | undefined;
    let started = false;
    for (let i = 0; i < input.length; i++) {
        const char = input.charAt(i);
        const next = input.charAt(i + 1);
        if (quote) {
            if (char === '\\' && (next === quote || next === '\\')) {
                current += next;
                i++;
            } else if (char === quote) quote = undefined;
            else current += char;
        } else if (char === '\\' && /[\s"'\\]/.test(next)) {
            // Only an escaped space or quote: `C:\dir` must keep its backslash.
            current += next;
            i++;
            started = true;
        } else if (char === '"' || char === "'") {
            quote = char;
            started = true;
        } else if (/\s/.test(char)) {
            if (started || current) result.push(current);
            current = '';
            started = false;
        } else current += char;
    }
    if (started || current) result.push(current);
    return result;
}

function quoteFor(shell: Shell, value: string): string {
    return shell === 'powershell'
        ? `'${value.replace(/['\u2018\u2019\u201A\u201B]/g, '$&$&')}'`
        : `'${value.replace(/'/g, "'\\''")}'`;
}

interface Filled {
    text: string;
    found: boolean;
}

/**
 * Fills `$ARGUMENTS`, `$ARGUMENTS[N]`, `$N` (0-based) and named arguments, in one pass, so an
 * argument that looks like a placeholder is never expanded again.
 *
 * Started without arguments, `$N` and named placeholders are left alone: command bodies often embed
 * shell such as `awk '{print $1}'`, and blanking those would corrupt the instructions.
 */
function fill(
    template: string,
    input: string,
    names: string[],
    shell?: Shell,
): Filled {
    const args = parseArguments(input);
    const quote = (value: string) => (shell ? quoteFor(shell, value) : value);
    const escaped = names.map((name) =>
        name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
    );
    const positional = args.length ? '|\\$(\\d+)(?!\\w)' : '|(?!)()';
    const named =
        args.length && names.length
            ? `|\\$(${escaped.join('|')})(?![\\[\\w])`
            : '|(?!)()';
    const pattern = new RegExp(
        `\\$ARGUMENTS\\[(\\d+)\\]|\\$ARGUMENTS\\b${positional}${named}`,
        'g',
    );
    let found = false;
    const text = template.replace(
        pattern,
        (_whole, indexed?: string, short?: string, name?: string) => {
            found = true;
            const index = indexed ?? short;
            if (index === undefined && name === undefined)
                return shell ? args.map(quote).join(' ') : input;
            const value =
                args[index === undefined ? names.indexOf(name ?? '') : +index];
            return value === undefined ? '' : quote(value);
        },
    );
    return { text, found };
}

interface Embedded {
    start: number;
    end: number;
    command: string;
}

/** Finds embedded shell: a code block opened with ```! and inline !`command` after whitespace. */
function embeddedCommands(text: string): Embedded[] {
    const blocks = [
        ...text.matchAll(
            /^[ \t]*```![ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```[ \t]*$/gm,
        ),
    ].map((match) => ({
        start: match.index,
        end: match.index + match[0].length,
        command: match[1] ?? '',
    }));
    const inline = [...text.matchAll(/(^|\s)!`([^`\r\n]+)`/g)]
        .map((match) => ({
            start: match.index + (match[1] ?? '').length,
            end: match.index + match[0].length,
            command: match[2] ?? '',
        }))
        .filter(
            (item) =>
                !blocks.some(
                    (block) =>
                        item.start >= block.start && item.start < block.end,
                ),
        );
    return [...blocks, ...inline].sort((a, b) => a.start - b.start);
}

/** True when rendering would change the text, whatever the arguments. */
export function isDynamic(body: string, names: string[] = []): boolean {
    return embeddedCommands(body).length > 0 || fill(body, 'x', names).found;
}

/**
 * Turns a skill or command body into the prompt a harness would send when the user starts it.
 *
 * Embedded commands are found before arguments are filled in, and arguments inside them are
 * shell-quoted, so nothing the user types can become a command. Output is never scanned again.
 * A body with no placeholder gets the arguments appended.
 */
export async function render(
    body: string,
    input: string,
    { names = [], run, shell = 'bash' }: RenderOptions = {},
): Promise<string> {
    const embedded = run ? embeddedCommands(body) : [];
    const parts: Filled[] = [];
    const commands: string[] = [];
    let found = false;
    let cursor = 0;
    for (const item of embedded) {
        parts.push(fill(body.slice(cursor, item.start), input, names));
        const command = fill(item.command, input, names, shell);
        commands.push(command.text);
        found ||= command.found;
        cursor = item.end;
    }
    parts.push(fill(body.slice(cursor), input, names));
    found ||= parts.some((part) => part.found);
    // One at a time, in the order written: a later command may build on an earlier one.
    const outputs: string[] = [];
    for (const command of commands) outputs.push(await run!(command));
    const text = parts
        .map((part, index) => part.text + (outputs[index] ?? ''))
        .join('')
        .trim();
    return found || !input.trim() ? text : `${text}\n\nARGUMENTS: ${input}`;
}

export async function runShell(
    shell: Shell,
    command: string,
    options: { cwd: string; env: Record<string, string | undefined> },
): Promise<string> {
    if (shell === 'bash')
        return (await execute('bash', ['-c', command], options)).text;
    const args = ['-NoProfile', '-NonInteractive', '-Command', command];
    // PowerShell 7 is `pwsh` everywhere; `powershell` is the 5.1 that ships with Windows.
    const result = await execute('pwsh', args, options);
    return result.missing
        ? (await execute('powershell', args, options)).text
        : result.text;
}

function execute(
    file: string,
    args: string[],
    options: { cwd: string; env: Record<string, string | undefined> },
): Promise<{ text: string; missing: boolean }> {
    return new Promise((resolve) => {
        const child = execFile(
            file,
            args,
            { ...options, timeout: 30_000, maxBuffer: 4 * 1024 * 1024 },
            // A failing command still yields text, so the model can see what went wrong.
            (error, stdout, stderr) => {
                const output = (stdout + stderr).trimEnd();
                resolve({
                    text: error
                        ? `${output}\n[command failed: ${error.message.split('\n')[0]}]`.trimStart()
                        : output,
                    missing: error?.code === 'ENOENT',
                });
            },
        );
        child.stdin?.end();
    });
}
