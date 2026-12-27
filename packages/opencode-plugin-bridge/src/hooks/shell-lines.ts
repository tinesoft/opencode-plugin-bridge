/** What a line of shell code runs, as far as Claude Code tells for its `if` rules. */
export interface Commands {
    /** In every form that a rule can name them by. */
    commands: string[];
    /** True when a part is only known once it runs, such as `$(date)`. */
    unclear: boolean;
    /** It is one command, and nothing else. */
    isPlain: boolean;
    /** It holds lines of text for a command. */
    hasDocument: boolean;
}

/** Programs that start the one after them. */
const WRAPPERS = new Set(
    'builtin chrt command doas env exec flock gnice gnohup gstdbuf gtimeout gxargs ionice ltrace nice nocorrect noglob nohup nsenter pkexec sandbox-exec setsid stdbuf strace sudo taskset time timeout unshare watch xargs'.split(
        ' ',
    ),
);
/** Commands that set variables, with words such as `A=1`. */
const SETTERS = new Set('declare export local readonly typeset'.split(' '));
/**
 * Programs for which an argument that isn't known leaves it at that. For others, such as `node`, Claude
 * Code runs every hook then. It has more that belong here, but only these are compared with it in `e2e/`.
 */
export const PLAIN_PROGRAMS = new Set(
    'aws base64 basename bc cargo cat cd chmod chown claude cmake code copilot cp curl cut date dd df diff dirname docker du echo eslint false fd file gcc gcloud gh git go gradle grep gzip head helm install java jest jq kill kubectl less ln ls make md5sum mkdir mv mvn nano npm npx nx open opencode openssl patch pip pkill pnpm poetry popd prettier ps psql pushd pwd pytest readlink realpath redis-cli rg rm rmdir rsync rustc scp sed seq sha256sum sleep sort sqlite3 ssh stat tail tar tee terraform touch tr true tsc turbo type uniq unzip uv vim vitest wc wget which whoami yarn yq zip'.split(
        ' ',
    ),
);
/** The words that join commands: what has to be open before each, and what is after it. */
const KEYWORDS: Record<string, [string | undefined, string | undefined]> = {
    '!': [undefined, undefined],
    if: [undefined, 'if'],
    then: ['if', 'then'],
    elif: ['then', 'if'],
    else: ['then', 'then'],
    fi: ['then', undefined],
    while: [undefined, 'while'],
    until: [undefined, 'while'],
    do: ['while', 'do'],
    done: ['do', undefined],
};
const UNREADABLE = new Set('{ } case esac for function in select'.split(' '));

const ASSIGNMENT = /^[A-Za-z_]\w*\+?=/;
/** What a command that sets variables may get. */
const NAME = /^[A-Za-z_]\w*(\+?=|$)/;
/** In `bare`, for what is quoted. */
const QUOTED = '\0';
/** Claude Code takes no longer line apart. */
const MAX_LENGTH = 10_000;
const MAX_DEPTH = 20;

interface Word {
    text: string;
    /** As it is written. */
    raw: string;
    /** Without its quoted parts, which have no special meaning. */
    bare: string;
    /** Holds `$(...)`, or a variable. */
    substitutes: boolean;
    varies: boolean;
    /** Holds `$((...))`. */
    sums: boolean;
}

/**
 * Splits a line into the commands it runs. Undefined for anything but plain commands, joined in the
 * usual ways: Claude Code doesn't take the rest apart either, and then a hook runs whatever its rule.
 */
export function commandsOf(line: string, depth = 0): Commands | undefined {
    // Characters that a shell may read in another way than it seems.
    if (
        line.length > MAX_LENGTH ||
        depth > MAX_DEPTH ||
        /[^\S \t\n]|(?![\t\n])[\p{Cc}\p{Cf}]|\\[ \t]/u.test(line)
    )
        return undefined;
    try {
        return new Reader(line, depth).read();
    } catch (error) {
        if (error instanceof Unreadable) return undefined;
        throw error;
    }
}

class Unreadable extends Error {}

class Reader {
    private at = 0;
    private readonly commands: string[] = [];
    private unclear = false;
    private isPlain = true;
    private words: Word[] = [];
    private word: Word | undefined;
    /** The command has had a file since it began, after which no argument may come. */
    private isRedirected = false;
    /** The next word is a file, not an argument. */
    private toFile = false;
    private hasFile = false;
    /** The command begins with a file, as in `> f zap`. */
    private isLate = false;
    /** The next word is `<<< text`, which counts as part of the command. */
    private isText = false;
    private texts: Word[] = [];
    /** The line after which a text ends that starts on the next line. */
    private documentMark = '';
    private hasDocument = false;
    private isUnknown = false;
    /** What is open: `(`, or the last word of an `if` or a loop. */
    private readonly open: string[] = [];
    /** What an operator can follow. */
    private isDone = false;
    /** Only an operator can follow, such as after `)`. */
    private isClosed = false;
    /** A variable has been set, so what comes later can depend on it. */
    private isSet = false;
    /** An operator needs another command. */
    private isJoined = false;

    constructor(
        private readonly line: string,
        private readonly depth: number,
    ) {}

    read(): Commands {
        const { line } = this;
        while (this.at < line.length) this.next(line[this.at] ?? '');
        this.endCommand();
        if (this.open.length || this.isJoined || this.documentMark)
            throw new Unreadable();
        // What isn't known only counts as that when the line is one command.
        if (this.unclear && !this.isPlain) throw new Unreadable();
        if (this.hasDocument && this.isUnknown) throw new Unreadable();
        return {
            commands: this.commands,
            unclear: this.unclear,
            isPlain: this.isPlain && this.commands.length > 0,
            hasDocument: this.hasDocument,
        };
    }

    private next(char: string): void {
        const { line } = this;
        const after = line[this.at + 1];
        if (char === '\\') {
            const isInside = this.words.length > 0 || this.isJoined;
            const isJoin = after === '\n' && !this.word && isInside;
            if (after === undefined || (/[\s\\]/.test(after) && !isJoin))
                throw new Unreadable();
            if (!isJoin) this.add(after, char + after, QUOTED);
            this.at += 2;
        } else if (char === "'") {
            const end = line.indexOf("'", this.at + 1);
            if (end < 0) throw new Unreadable();
            const text = line.slice(this.at + 1, end);
            this.add(text, `'${text}'`, QUOTED);
            this.at = end + 1;
        } else if (char === '"') this.quoted();
        else if (char === '`' || char === '$') this.expansion(false);
        else if (/[<>]/.test(char) || (char === '&' && after === '>'))
            this.redirect();
        else if (char === '#' && !this.word) {
            if (this.isJoined || this.hasFile) throw new Unreadable();
            this.isPlain = false;
            const start = this.at;
            while (this.at < line.length && line[this.at] !== '\n') this.at++;
            if (/["'`$\\{]/.test(line.slice(start, this.at)))
                throw new Unreadable();
        } else if (/[\n;&|()]/.test(char)) this.operator();
        else if (/\s/.test(char)) {
            this.endWord();
            this.at++;
        } else {
            this.add(char, char, char);
            this.at++;
        }
    }

    private add(text: string, raw: string, bare: string): Word {
        this.word ??= {
            text: '',
            raw: '',
            bare: '',
            substitutes: false,
            varies: false,
            sums: false,
        };
        this.word.text += text;
        this.word.raw += raw;
        this.word.bare += bare;
        return this.word;
    }

    private quoted(): void {
        const { line } = this;
        this.add('', '"', QUOTED);
        for (this.at++; line[this.at] !== '"'; ) {
            const char = line[this.at];
            if (char === undefined) throw new Unreadable();
            if (char === '\\') {
                const after = line[this.at + 1] ?? '';
                const isEscape = /["$`\\]/.test(after);
                this.add(isEscape ? after : char + after, char + after, '');
                this.at += 2;
            } else if (char === '`' || char === '$') this.expansion(true);
            else {
                this.add(char, char, '');
                this.at++;
            }
        }
        this.add('', '"', '');
        this.at++;
    }

    private expansion(isQuoted: boolean): void {
        const { line, at } = this;
        const rest = line.slice(at);
        const end = rest.startsWith('`')
            ? line.indexOf('`', at + 1)
            : /^\$\((?!\()/.test(rest)
              ? closing(line, at + 2)
              : undefined;
        if (end !== undefined) {
            const text = line.slice(at + (rest.startsWith('`') ? 1 : 2), end);
            const inner =
                end < 0 ||
                (/[\\']/.test(text) && documentIn(text) === undefined)
                    ? undefined
                    : commandsOf(text, this.depth + 1);
            if (!inner?.isPlain) throw new Unreadable();
            this.commands.push(...inner.commands);
            const raw = line.slice(at, end + 1);
            // It only stands for the text that is there.
            const document = isQuoted ? documentIn(text) : undefined;
            if (document !== undefined) this.hasDocument = true;
            else if (inner.hasDocument) throw new Unreadable();
            const word = this.add(document ?? raw, raw, QUOTED);
            word.substitutes ||= document === undefined;
            word.varies ||= inner.unclear;
            this.at = end + 1;
            return;
        }
        const [sum] = /^\$\(\([\d\s+*/%-]*\)\)/.exec(rest) ?? [];
        const [name] = /^\$([A-Za-z_]\w*|[\d@*#?$!-])/.exec(rest) ?? [];
        // A dollar sign that means nothing.
        const isText = isQuoted && /^\$[^\w({@*#?$!'-]/.test(rest);
        const found = sum ?? name ?? (isText ? '$' : undefined);
        if (found === undefined) throw new Unreadable();
        const isKnown = found !== name || name === '$HOME';
        const isInner = this.depth > 0 && (isQuoted || sum !== undefined);
        if (((!isKnown || sum) && isQuoted) || isInner) throw new Unreadable();
        if (!isKnown && this.word) throw new Unreadable();
        const word = this.add(found, found, QUOTED);
        word.sums ||= sum !== undefined;
        if (!isKnown) {
            word.varies = true;
            // More of the word would hide which one it is.
            if (/[^\s;&|()<>]/.test(line[at + found.length] ?? ' '))
                throw new Unreadable();
        }
        this.at += found.length;
    }

    /** `<<'E'`: the lines after this one up to `E` are text, in which nothing has a special meaning. */
    private document(): boolean {
        const [whole, , mark = ''] =
            DOCUMENT.exec(this.line.slice(this.at)) ?? [];
        if (!whole || this.word || this.isClosed || this.documentMark)
            return false;
        this.at += whole.length;
        this.documentMark = mark;
        this.hasDocument = true;
        this.hasFile = true;
        this.isRedirected = this.words.length > 0;
        return true;
    }

    private redirect(): void {
        if (this.document()) return;
        const { line } = this;
        const [sign = ''] =
            /^(&>>?|[<>]&(?=\d)|>>|>\||<<<|<(?![<>&(])|>(?![&(]))/.exec(
                line.slice(this.at),
            ) ?? [];
        if (!sign || this.toFile || this.isClosed) throw new Unreadable();
        // `2>` names a stream, not an argument.
        if (this.word && /^\d+$/.test(this.word.raw) && !sign.startsWith('&'))
            this.word = undefined;
        if (this.word?.raw.startsWith('{')) throw new Unreadable();
        this.endWord();
        this.isPlain = false;
        if (sign === '<<<' && /\d/.test(line[this.at - 1] ?? ''))
            throw new Unreadable();
        this.isRedirected = this.words.length > 0;
        this.isText = sign === '<<<';
        this.toFile = true;
        this.hasFile = true;
        this.at += sign.length;
    }

    private operator(): void {
        const { line } = this;
        const [sign = ''] =
            /^(&&|\|\||\|&|[\n;&|()])/.exec(line.slice(this.at)) ?? [];
        this.at += sign.length;
        if (sign === '(') {
            const isStart = !this.word && !this.words.length && !this.toFile;
            if (!isStart || this.isClosed || line[this.at] === '(')
                throw new Unreadable();
            this.open.push(sign);
            this.isPlain = false;
            this.isDone = false;
            this.isJoined = false;
            return;
        }
        this.endWord();
        const isInTest =
            this.words[0]?.raw === '[[' && this.words.at(-1)?.raw !== ']]';
        if (/^(&&|\|\|)$/.test(sign) && isInTest) {
            this.add(sign, sign, sign);
            this.endWord();
            return;
        }
        this.endCommand();
        if (sign === '\n') {
            if (this.documentMark) {
                const end = documentEnd(line, this.at, this.documentMark);
                if (end < 0) throw new Unreadable();
                this.at = end;
                this.documentMark = '';
            }
            if (this.open.includes('(')) throw new Unreadable();
            if (!this.isJoined) this.isDone = false;
            this.isClosed = false;
            // A second line is a second command.
            if (this.commands.length && line.slice(this.at).trim())
                this.isPlain = false;
            return;
        }
        if (!this.isDone || this.isJoined) throw new Unreadable();
        this.isPlain = false;
        if (sign === ')') {
            if (this.open.pop() !== '(' || line[this.at] === ')')
                throw new Unreadable();
            this.isClosed = true;
            return;
        }
        if (
            (sign === ';' && this.open.includes('(')) ||
            (sign === '&' && this.open.length)
        )
            throw new Unreadable();
        this.isDone = false;
        this.isClosed = false;
        this.isJoined = sign !== ';' && sign !== '&';
    }

    private endWord(): void {
        const { word } = this;
        this.word = undefined;
        if (!word) return;
        const { bare, raw } = word;
        // `{a,b}` and `{1..3}` are several words, and `=a` is a path in some shells.
        if (
            /\{[^{}]*(,|\.\.)/.test(bare) ||
            (/[{}]/.test(bare) && bare.includes(QUOTED)) ||
            /\{[^}]*$/.test(bare) ||
            (raw.startsWith('=') && !/^\[\[?$/.test(this.words[0]?.raw ?? ''))
        )
            throw new Unreadable();
        if (this.toFile) {
            if (word.varies || word.substitutes || word.raw.includes('$'))
                throw new Unreadable();
            this.toFile = false;
            if (this.isText) this.texts.push(word);
        } else if (this.words.length || !this.keyword(word)) {
            if (this.isRedirected) throw new Unreadable();
            this.isLate ||= this.hasFile;
            this.words.push(word);
        }
    }

    /** Takes a word of the shell's own language, where a command can start. */
    private keyword({ raw }: Word): boolean {
        const { open } = this;
        // `[a]b` and `a[0]=1` can be more than they seem.
        const isOdd = raw.includes('[') && raw !== '[' && raw !== '[[';
        if (UNREADABLE.has(raw) || isOdd || this.isClosed)
            throw new Unreadable();
        const [before, after] = KEYWORDS[raw] ?? [];
        if (!Object.hasOwn(KEYWORDS, raw)) return false;
        if (before !== undefined && open.pop() !== before)
            throw new Unreadable();
        if (after !== undefined) open.push(after);
        this.isPlain = false;
        this.isDone = raw === 'fi' || raw === 'done';
        this.isClosed = this.isDone;
        this.isJoined = false;
        return true;
    }

    private endCommand(): void {
        this.endWord();
        if (this.toFile) throw new Unreadable();
        const { words, texts, hasFile, isLate, isSet } = this;
        this.words = [];
        this.texts = [];
        this.isRedirected = false;
        this.hasFile = false;
        this.isLate = false;
        if (!words.length) {
            if (hasFile) throw new Unreadable();
            return;
        }
        this.isDone = true;
        this.isJoined = false;
        const start = words.findIndex(({ raw }) => !ASSIGNMENT.test(raw));
        const lead = start < 0 ? words : words.slice(0, start);
        const rest = start < 0 ? [] : words.slice(start);
        if (lead.length) this.isPlain = false;
        const [program, ...args] = rest;
        const name = program?.text.replace(/^.*\//, '') ?? '';
        const isSetter = SETTERS.has(name);
        // What sets a variable is no argument.
        const values = [
            ...lead,
            ...(isSetter ? args.filter(({ raw }) => ASSIGNMENT.test(raw)) : []),
        ];
        const isUnknown = ({ varies, substitutes }: Word) =>
            varies || substitutes;
        const hasUnknown = rest.some(
            (word) => !values.includes(word) && isUnknown(word),
        );
        this.isUnknown ||= words.some(isUnknown);
        this.isSet ||= values.length > 0 || name === 'read';
        const isTest = name === '[' || name === '[[';
        if (
            !values.every(isPlainValue) ||
            // It depends on what was set before.
            (words.some(isUnknown) &&
                (isSet || lead.some(({ raw }) => !/=\$\(/.test(raw)))) ||
            (hasUnknown &&
                (words.some(({ sums }) => sums) ||
                    !PLAIN_PROGRAMS.has(program?.raw ?? ''))) ||
            (isSetter && !args.every(({ raw }) => NAME.test(raw))) ||
            // It sets variables that the loop then uses.
            (name === 'read' &&
                this.open.some((item) => /^(while|do)$/.test(item))) ||
            (lead.length && isLate) ||
            (!rest.length && hasFile) ||
            // Such as `'a b' c`.
            /\s/.test(program?.text ?? '') ||
            (this.depth > 0 && !PLAIN_PROGRAMS.has(program?.raw ?? '')) ||
            // It sets something in a way of its own.
            ((lead.length || isLate || isWrapper(program)) &&
                rest.some(
                    ({ raw }) =>
                        ['!', 'unset'].includes(raw) || SETTERS.has(raw),
                )) ||
            (isTest &&
                (hasFile ||
                    args.at(-1)?.raw !== (name === '[' ? ']' : ']]'))) ||
            (isTest && !areConditions(args.slice(0, -1)))
        )
            throw new Unreadable();
        this.unclear ||= hasUnknown;
        if (isTest)
            this.commands.push(
                rest
                    .slice(0, -1)
                    .map(({ text }) => text)
                    .join(' '),
            );
        for (let from = 0; from < words.length; from++) {
            // From each value on, from the program on, and from what a wrapper may start on: which of
            // its words are its own differs.
            if (from > lead.length && !words.slice(0, from).some(isWrapper))
                break;
            for (const part of [
                words.slice(from),
                ...(texts.length ? [[...words.slice(from), ...texts]] : []),
            ]) {
                this.commands.push(
                    part
                        .map(({ text }) => text)
                        .join(' ')
                        .trim(),
                );
                this.commands.push(part.map(({ raw }) => raw).join(' '));
            }
        }
    }
}

/** Whether a word such as `A=1` or `A=$(date)` sets a variable without anything that Claude Code won't follow. */
const isPlainValue = ({ raw, varies, substitutes }: Word) =>
    !varies &&
    !/^IFS\+?=/.test(raw) &&
    !/=~/.test(raw) &&
    (!substitutes || /^\w+=\$\([^]*\)$/.test(raw)) &&
    !/\)\$\(/.test(raw);

const DOCUMENT = /^<<(['"])([A-Za-z_]\w*)\1(?=[ \t]*\n)/;

/** Where the text goes on after a line that is `mark`. -1 when there is none. */
function documentEnd(line: string, from: number, mark: string): number {
    for (let at = from; at < line.length; ) {
        const next = line.indexOf('\n', at);
        const end = next < 0 ? line.length : next;
        if (line.slice(at, end) === mark) return end;
        at = end + 1;
    }
    return -1;
}

const isWrapper = (word: Word | undefined) =>
    WRAPPERS.has(word?.text.replace(/^.*\//, '') ?? '');

/** The text that `cat <<'E'` prints, when a substitution is nothing but that. */
function documentIn(text: string): string | undefined {
    const [whole = '', , mark = ''] =
        /^\s*cat <<(['"])([A-Za-z_]\w*)\1[ \t]*\n/.exec(text) ?? [];
    if (!whole) return undefined;
    const end = documentEnd(text, whole.length, mark);
    return end < 0 || text.slice(end).trim()
        ? undefined
        : text.slice(whole.length, end - mark.length).trimEnd();
}

const areConditions = (words: Word[]) => {
    const parts: string[][] = [[]];
    for (const { raw } of words)
        if (raw === '&&' || raw === '||') parts.push([]);
        else parts.at(-1)?.push(raw);
    return parts.every(isCondition);
};

/** One condition of `[[ ... ]]`. Claude Code takes nothing else apart. */
const isCondition = (words: string[]) => {
    const [first = '', second = '', ...more] =
        words[0] === '!' ? words.slice(1) : words;
    return more.length
        ? more.length === 1 && /^(=|==|!=|=~|-\w+)$/.test(second)
        : !second || /^-\w$/.test(first);
};

/** Where the parenthesis opened before `from` closes, quotes skipped. -1 when it doesn't. */
function closing(line: string, from: number): number {
    let open = 1;
    for (let at = from; at < line.length; at++) {
        const char = line[at];
        const [document, , mark = ''] =
            char === '<' ? (DOCUMENT.exec(line.slice(at)) ?? []) : [];
        if (document) {
            const start = line.indexOf('\n', at) + 1;
            const end = documentEnd(line, start, mark);
            if (end < 0) return -1;
            at = end - 1;
        } else if (char === '\\') at++;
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
        else if (quote === '"' && line.startsWith('$(', at)) {
            const end = closing(line, at + 2);
            if (end < 0) return -1;
            at = end;
        }
    }
    return -1;
}
