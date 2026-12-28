/** Escapes of Codex CLI's kind of regular expression that JavaScript has under another name. */
const RENAMED: Record<string, string> = { A: '^', z: '$' };

/**
 * What the matcher of a Codex CLI hook covers. Undefined when the bridge can't tell, so the hook can't run.
 *
 * Codex CLI knows another kind of regular expression than JavaScript. It refuses one that looks around or
 * goes back to a group, and so does this. What only it can read, such as `[[:alpha:]]`, is refused too.
 */
export function codexMatcher(
    matcher: string | undefined,
): ((name: string) => boolean) | undefined {
    if (matcher === undefined || matcher === '' || matcher === '*')
        return () => true;
    if (/^[\w|]+$/.test(matcher)) {
        const names = matcher.split('|');
        return (name) => names.includes(name);
    }
    const [flag = ''] = /^\(\?i\)/.exec(matcher) ?? [];
    const source = translated(matcher.slice(flag.length));
    if (source === undefined) return undefined;
    try {
        const pattern = new RegExp(source, flag ? 'iu' : 'u');
        return (name) => pattern.test(name);
    } catch {
        return undefined;
    }
}

function translated(source: string): string | undefined {
    if (/\(\?<?[=!]/.test(source)) return undefined;
    let isInSet = false;
    let isRefused = false;
    const result = source.replace(
        /\\([^])|\(\?P<|&&|--|~~|[[\]]/g,
        (found, escaped: string | undefined, at: number) => {
            if (escaped !== undefined) {
                // A group to go back to, a control sign, or the edge of a word.
                if (/[0-9ck<>]/.test(escaped)) isRefused = true;
                const renamed = isInSet ? undefined : RENAMED[escaped];
                if (renamed) return renamed;
                // Any sign can be escaped there, but only some here.
                return /[A-Za-z^$\\.*+?()[\]{}|/]/.test(escaped) ||
                    (isInSet && escaped === '-')
                    ? found
                    : escaped;
            }
            if (found === '(?P<') return isInSet ? found : '(?<';
            if (found === '[') {
                // A set within a set, or a class such as `[:alpha:]`.
                if (isInSet) isRefused = true;
                isInSet = true;
            } else if (found === ']') {
                // As the first sign of a set, it is one of its characters there. Here it would end the set.
                if (isInSet && /\[\^?$/.test(source.slice(0, at)))
                    isRefused = true;
                isInSet = false;
            } else if (isInSet) isRefused = true;
            return found;
        },
    );
    return isRefused ? undefined : result;
}
