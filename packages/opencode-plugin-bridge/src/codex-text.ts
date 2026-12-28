/** What Rust takes as white space. JavaScript also has U+FEFF, and not U+0085. */
const SPACE =
    /[\t-\r \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/;

// With one pattern for a whole run, the time would grow with the square of its length: JavaScript tries again from
// each character of it. A hook can print any text.

/** A text without the space around it, as Codex CLI sees that. */
export function trimmed(text: string): string {
    let start = 0;
    let end = text.length;
    while (start < end && SPACE.test(text.charAt(start))) start++;
    while (end > start && SPACE.test(text.charAt(end - 1))) end--;
    return text.slice(start, end);
}

/** A text without the dots at its end. */
export function withoutDots(text: string): string {
    let end = text.length;
    while (text.charAt(end - 1) === '.') end--;
    return text.slice(0, end);
}

/** The order of Rust, which differs from that of JavaScript beyond U+FFFF. */
export const byBytes = (a: string, b: string): number =>
    Buffer.compare(Buffer.from(a), Buffer.from(b));
