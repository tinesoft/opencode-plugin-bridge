/** One change of a patch, as Claude Code would make it with `Edit` or `Write`. */
export interface PatchPart {
    name: 'Edit' | 'Write';
    /** The file as the patch names it. */
    file: string;
    before: string;
    after: string;
    /** Whether a changed part can be written back into the patch. */
    fixed: boolean;
}

const HEADER = /^\*\*\* (Add File|Update File|Delete File|Move to): (.*)$/;

/**
 * Takes a patch of opencode's `patch` tool apart. Undefined when it isn't clear which files it changes:
 * a hook that guards files must not miss one.
 */
export function readPatch(text: string): PatchPart[] | undefined {
    const bare = text
        .trim()
        .replace(/^(?:cat\s+)?<<(['"]?)(\w+)\1\r?\n([^]*?)\r?\n\2$/, '$3');
    const lines = bare.trim().split(/\r?\n/);
    if (
        lines.shift()?.trim() !== '*** Begin Patch' ||
        lines.pop()?.trim() !== '*** End Patch'
    )
        return undefined;
    if (/^\*\*\* Environment ID: /.test(lines[0] ?? '')) lines.shift();
    const parts: PatchPart[] = [];
    let kind = '';
    let file = '';
    let before: string[] = [];
    let after: string[] = [];
    const endChunk = () => {
        if (kind === 'Update File' && before.length + after.length)
            parts.push({
                name: 'Edit',
                file,
                before: before.join('\n'),
                after: after.join('\n'),
                fixed: false,
            });
        if (kind === 'Add File')
            parts.push({
                name: 'Write',
                file,
                before: '',
                after: after.map((line) => `${line}\n`).join(''),
                fixed: false,
            });
        before = [];
        after = [];
    };
    for (const line of lines) {
        const [, header, name = ''] = HEADER.exec(line.trim()) ?? [];
        if (header) {
            // In a chunk, such a line could be text that starts with a space.
            if (line.startsWith(' ') && before.length + after.length)
                return undefined;
            if (!name.trim()) return undefined;
            if (header === 'Move to') {
                if (kind !== 'Update File') return undefined;
                parts.push(whole(name.trim()));
                continue;
            }
            endChunk();
            kind = header;
            file = name.trim();
            if (kind === 'Delete File') parts.push(whole(file));
        } else if (kind === 'Add File') {
            if (!line.startsWith('+')) return undefined;
            after.push(line.slice(1));
        } else if (kind === 'Update File') {
            if (line.startsWith('@@')) endChunk();
            else if (line.trim() === '*** End of File') continue;
            else if (line === '' || line.startsWith(' ')) {
                before.push(line.slice(1));
                after.push(line.slice(1));
            } else if (line.startsWith('-')) before.push(line.slice(1));
            else if (line.startsWith('+')) after.push(line.slice(1));
            else return undefined;
        } else if (line.trim()) return undefined;
    }
    endChunk();
    return parts;
}

/** A file that is deleted, or that another is moved to. */
const whole = (file: string): PatchPart => ({
    name: 'Write',
    file,
    before: '',
    after: '',
    fixed: true,
});

/** Writes parts that a hook changed as a patch again. None of them may be `fixed`. */
export function writePatch(parts: PatchPart[]): string {
    const lines = (text: string, mark: string) =>
        text === '' ? [] : text.split('\n').map((line) => mark + line);
    return [
        '*** Begin Patch',
        ...parts.flatMap(({ name, file, before, after }, index) => {
            if (name === 'Write')
                return [
                    `*** Add File: ${file}`,
                    ...lines(after.replace(/\n$/, ''), '+'),
                ];
            const previous = parts[index - 1];
            return [
                ...(previous?.name === 'Edit' && previous.file === file
                    ? []
                    : [`*** Update File: ${file}`]),
                '@@',
                ...lines(before, '-'),
                ...lines(after, '+'),
            ];
        }),
        '*** End Patch',
    ].join('\n');
}
