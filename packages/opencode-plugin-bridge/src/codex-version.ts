import { readdirSync } from 'node:fs';

/** The version of a plugin that Codex CLI uses, by its folder's name: `local`, or else the highest. */
export function versionInUse(folder: string): string | undefined {
    let versions: string[] = [];
    try {
        versions = readdirSync(folder, { withFileTypes: true })
            // A link doesn't count.
            .filter((entry) => entry.isDirectory())
            .map(({ name }) => name)
            .filter((name) => /^[\w.+-]+$/.test(name));
    } catch {
        // Not installed.
    }
    return versions.includes('local')
        ? 'local'
        : versions.sort(compareVersions).at(-1);
}

const VERSION =
    /^(\d+)\.(\d+)\.(\d+)(?:-([\dA-Za-z.-]+))?(?:\+([\dA-Za-z.-]+))?$/;

/** By the rules of semantic versions, or as text when either isn't one. */
function compareVersions(a: string, b: string): number {
    const [left, right] = [VERSION.exec(a), VERSION.exec(b)];
    if (!left || !right) return a < b ? -1 : 1;
    for (const part of [1, 2, 3]) {
        const difference = Number(left[part]) - Number(right[part]);
        if (difference) return difference;
    }
    // A version comes after its previews, and before its own builds.
    if (!left[4] !== !right[4]) return left[4] ? -1 : 1;
    return compareParts(left[4], right[4]) || compareParts(left[5], right[5]);
}

function compareParts(a = '', b = ''): number {
    const [left, right] = [a.split('.'), b.split('.')];
    for (const [index, one] of left.entries()) {
        const other = right[index];
        if (other === undefined) return 1;
        if (one === other) continue;
        const numbers = [one, other].map((part) => /^\d+$/.test(part));
        if (numbers[0] && numbers[1]) return Number(one) - Number(other);
        if (numbers[0] !== numbers[1]) return numbers[0] ? -1 : 1;
        return one < other ? -1 : 1;
    }
    return left.length - right.length;
}
