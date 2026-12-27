import { createHash, type Hash } from 'node:crypto';
import {
    closeSync,
    constants,
    lstatSync,
    openSync,
    readdirSync,
    readSync,
} from 'node:fs';
import path from 'node:path';
import { setImmediate as breathe } from 'node:timers/promises';

const MB = 1024 * 1024;
/** Codex CLI has no limits here. A check beyond these would take seconds, before every tool call. */
const LIMITS = { bytes: 512 * MB, entries: 50_000 };
const CHUNK = 256 * 1024;
/** How long opencode may stand still for a check, in milliseconds. */
const SLICE_MS = 8;
/** What comes and goes when a plugin's Python runs. Codex CLI doesn't look at it. */
const LEFT_OUT = /^(?:__pycache__|\.venv)$|\.(?:pyc|egg-info)$/;

/**
 * Codex CLI's hash of all files of a plugin. It throws for a plugin that Codex CLI finds none for, such as one
 * with a link, and for one that changes meanwhile. opencode goes on between the steps.
 */
export async function contentHash(
    root: string,
    signal?: Pick<AbortSignal, 'throwIfAborted'>,
    limits = LIMITS,
): Promise<string> {
    const hash = createHash('sha256').update('codex-plugin-bundle-v1');
    let pausedAt = Date.now();
    const steps = walk(root, hash, { ...limits });
    while (!steps.next().done) {
        if (Date.now() - pausedAt < SLICE_MS) continue;
        await breathe();
        signal?.throwIfAborted();
        pausedAt = Date.now();
    }
    return `sha256:${hash.digest('hex')}`;
}

const lengthOf = (size: number) => {
    const bytes = Buffer.alloc(8);
    bytes.writeBigUInt64LE(BigInt(size));
    return bytes;
};
const byBytes = (a: string, b: string) =>
    Buffer.compare(Buffer.from(a), Buffer.from(b));

/** Adds a plugin's files to the hash. It stops after each small step. */
function* walk(root: string, hash: Hash, left: typeof LIMITS): Generator<void> {
    const pending = [''];
    for (;;) {
        const name = pending.pop();
        if (name === undefined) return;
        const target = path.join(root, name);
        const entry = lstatSync(target);
        const bytes = Buffer.from(name);
        hash.update(lengthOf(bytes.length)).update(bytes);
        if (entry.isDirectory()) {
            hash.update('directory');
            const names = readdirSync(target).filter(
                (item) => !LEFT_OUT.test(item),
            );
            left.entries -= names.length;
            if (left.entries < 0)
                throw new Error('the plugin has too many files to check');
            pending.push(
                ...names
                    .sort(byBytes)
                    .reverse()
                    .map((item) => (name ? path.join(name, item) : item)),
            );
        } else if (entry.isFile() && name) {
            left.bytes -= entry.size;
            if (left.bytes < 0)
                throw new Error(
                    'the files of the plugin are too large to check',
                );
            hash.update('file').update(lengthOf(entry.size));
            yield* read(target, entry.size, hash);
        } else
            throw new Error(
                name
                    ? `the plugin has a link or something else that is no file: ${target}`
                    : 'the folder of the plugin is none',
            );
        yield;
    }
}

function* read(file: string, size: number, hash: Hash): Generator<void> {
    // What has taken its place since must not be followed, or waited for.
    const { O_RDONLY, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = constants;
    const opened = openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    try {
        const chunk = Buffer.alloc(Math.min(CHUNK, size + 1));
        let total = 0;
        for (;;) {
            const count = readSync(opened, chunk);
            if (!count) break;
            total += count;
            if (total > size) break;
            hash.update(chunk.subarray(0, count));
            yield;
        }
        if (total !== size)
            throw new Error('a file of the plugin changed during the check');
    } finally {
        closeSync(opened);
    }
}
