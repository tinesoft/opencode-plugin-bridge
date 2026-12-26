import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { parse, type ParseError } from 'jsonc-parser';
import { isRecord } from './frontmatter.ts';

/** Every read is best effort: a store another tool owns can be missing, partial or mid-write. */
export function readText(file: string): string | undefined {
    try {
        return readFileSync(file, 'utf8');
    } catch {
        return undefined;
    }
}

/** Reads a JSON object, comments allowed (Copilot writes some). Undefined when missing or broken. */
export function readObject(file: string): Record<string, unknown> | undefined {
    const text = readText(file);
    if (text === undefined) return undefined;
    const errors: ParseError[] = [];
    const value: unknown = parse(text.replace(/^\uFEFF/, ''), errors, {
        allowTrailingComma: true,
    });
    return errors.length === 0 && isRecord(value) ? value : undefined;
}

export function record(value: unknown): Record<string, unknown> {
    return isRecord(value) ? value : {};
}

export function isDirectory(target: string): boolean {
    return statSync(target, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

export function isFile(target: string): boolean {
    return statSync(target, { throwIfNoEntry: false })?.isFile() ?? false;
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
export function real(target: string): string {
    try {
        return realpathSync(target);
    } catch {
        return path.resolve(target);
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
