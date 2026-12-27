/** What Rust takes as white space. JavaScript also has U+FEFF, and not U+0085. */
const SPACE = String.raw`[\t-\r \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+`;
const AROUND = new RegExp(`^${SPACE}|${SPACE}$`, 'g');

/** A text without the space around it, as Codex CLI sees that. */
export const trimmed = (text: string): string => text.replace(AROUND, '');
