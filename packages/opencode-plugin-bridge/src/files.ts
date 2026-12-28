import {
    existsSync,
    lstatSync,
    readdirSync,
    readFileSync,
    readlinkSync,
    realpathSync,
    statSync,
} from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { parse, type ParseError } from 'jsonc-parser';
import type { Budget } from './budget.ts';
import { isRecord } from './frontmatter.ts';

/**
 * Every read is best effort: a store another tool owns can be missing, partial or mid-write. What a plugin
 * brings is read with its budget, which can refuse it.
 */
export function readText(file: string, budget?: Budget): string | undefined {
    const found = stat(file);
    // A link to a device could be read forever.
    if (!found?.isFile()) return undefined;
    if (budget && !budget.allowsFile(file, found.size)) return undefined;
    try {
        return readFileSync(file, 'utf8');
    } catch {
        return undefined;
    }
}

/** Reads a JSON object, comments allowed (Copilot writes some). Undefined when missing or broken. */
export function readObject(
    file: string,
    budget?: Budget,
): Record<string, unknown> | undefined {
    const text = readText(file, budget);
    if (text === undefined) return undefined;
    const errors: ParseError[] = [];
    try {
        const value: unknown = parse(text.replace(/^\uFEFF/, ''), errors, {
            allowTrailingComma: true,
        });
        return errors.length === 0 && isRecord(value) ? value : undefined;
    } catch {
        budget?.refuse(file, 'is nested too deep');
        return undefined;
    }
}

/** More than any real settings file. A repository could bring one that takes minutes to go through. */
const MAX_SETTINGS = 1_000_000;

/** Reads a settings file that a repository can bring. */
export function readRepositorySettings(
    file: string,
): Record<string, unknown> | undefined {
    return isOversized(file) ? undefined : readObject(file);
}

/** True for a settings file of a repository that is too large to go through. */
export function isOversized(file: string): boolean {
    return (stat(file)?.size ?? 0) > MAX_SETTINGS;
}

/** Merges what each folder of a project enables. An off switch in any of them counts. */
export function mergeEnabled(
    folders: Record<string, unknown>[],
): Record<string, unknown> {
    const merged: Record<string, unknown> = {};
    for (const [key, value] of folders.flatMap(Object.entries))
        if (merged[key] !== false) merged[key] = value;
    return merged;
}

/** True when a JSON file is there, and doesn't hold an object that can be read. */
export function isBroken(file: string): boolean {
    return existsSync(file) && readObject(file) === undefined;
}

export function record(value: unknown): Record<string, unknown> {
    return isRecord(value) ? value : {};
}

export function isDirectory(target: string): boolean {
    return stat(target)?.isDirectory() ?? false;
}

export function isFile(target: string): boolean {
    return stat(target)?.isFile() ?? false;
}

function stat(target: string, look: typeof lstatSync = statSync) {
    try {
        return look(target, { throwIfNoEntry: false });
    } catch {
        // No permission, or a link that leads to itself.
        return undefined;
    }
}

/** The user's home folder. Empty when there is none, which Node on Windows also makes of a variable that is empty or `.`. */
export function homeFolder(): string {
    try {
        return homedir();
    } catch {
        return '';
    }
}

/** Entry names in a stable order, without hidden ones. */
export function entries(directory: string): string[] {
    try {
        return readdirSync(directory)
            .filter((name) => !name.startsWith('.') && name !== 'node_modules')
            .sort();
    } catch {
        return [];
    }
}

/** The path with symlinks resolved, or as given when it doesn't exist. */
export function real(
    target: string,
    resolve: typeof realpathSync.native = realpathSync,
): string {
    try {
        return resolve(target);
    } catch {
        return path.resolve(target);
    }
}

/**
 * Where a path really leads, also when there is no file yet: a link in a folder above it counts, and so
 * does a link to what doesn't exist. Undefined for links that go round in a circle.
 */
export function destination(target: string, links = 40): string | undefined {
    try {
        return realpathSync(target);
    } catch {
        const parent = path.dirname(target);
        if (parent === target) return target;
        const folder = destination(parent, links);
        if (folder === undefined) return undefined;
        const file = path.join(folder, path.basename(target));
        let link: string;
        try {
            link = readlinkSync(file);
        } catch {
            return file;
        }
        return links > 0
            ? destination(path.resolve(folder, link), links - 1)
            : undefined;
    }
}

/** True when `target` is `root` or below it, once symlinks are resolved. */
export function contains(root: string, target: string): boolean {
    const relative = path.relative(real(root), real(target));
    return (
        relative === '' ||
        (relative !== '..' &&
            !relative.startsWith(`..${path.sep}`) &&
            !path.isAbsolute(relative))
    );
}

/**
 * The main checkout of a Git worktree. Undefined for any other folder, and for one that only claims to
 * be a worktree: the main repository must point back at it, so a link to the `.git` of another won't do.
 */
export function mainCheckout(directory: string): string | undefined {
    const link = path.join(directory, '.git');
    if (!stat(link, lstatSync)?.isFile()) return undefined;
    const target = /^gitdir: (.+)$/m.exec(readText(link) ?? '')?.[1]?.trim();
    if (!target) return undefined;
    const gitDir = path.resolve(directory, target);
    const read = (name: string) => {
        const text = readText(path.join(gitDir, name))?.trim();
        return text ? real(path.resolve(gitDir, text)) : undefined;
    };
    const common = read('commondir');
    return common &&
        path.basename(common) === '.git' &&
        path.dirname(real(gitDir)) === path.join(common, 'worktrees') &&
        read('gitdir') === path.join(real(directory), '.git')
        ? path.dirname(common)
        : undefined;
}
