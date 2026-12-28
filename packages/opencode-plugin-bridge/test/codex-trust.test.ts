import {
    linkSync,
    mkdirSync,
    renameSync,
    rmSync,
    symlinkSync,
    truncateSync,
} from 'node:fs';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { contentHash } from '../src/codex-content.ts';
import { approvedRoot } from '../src/codex-trust.ts';
import { FakeHome } from './fake-home.ts';

let home: FakeHome;
const folder = 'store/x';
const root = `${folder}/1.0.0`;
/**
 * What the real CLI gave for these files on Linux. By its source, names count with the system's own separator, so the
 * hash is another on Windows. That one was made by hand from the source.
 */
const HASH =
    process.platform === 'win32'
        ? 'sha256:085b259ce8182af8f0a0309b7de867a5caa1b1737025df27e3842cea8de6f536'
        : 'sha256:7c239b910984fd6e905aea599789f65040bfc8810a61542d5a5513503a951e1b';
const HOOKS =
    '{"hooks":{"PreToolUse":[{"hooks":[{"type":"command","command":"echo"}]}]}}';

beforeEach(() => {
    home = new FakeHome();
    put(root);
});
afterEach(() => home.remove());

function put(target: string): void {
    home.write(`${target}/.codex-plugin/plugin.json`, '{"name":"x"}')
        .write(`${target}/hooks/hooks.json`, HOOKS)
        .write(`${target}/a/b.txt`, 'hi\n')
        .write(`${target}/a.txt`, '')
        .write(`${target}/a-b/c`, '1')
        // Capitals come first. Not `A`, which is the same as `a` on macOS and Windows.
        .write(`${target}/B/z`, '2')
        .write(`${target}/é.txt`, 'é');
    mkdirSync(home.at(target, 'empty'));
}
const check = (isChanged = false) =>
    approvedRoot({
        key: 'k',
        folder: home.at(folder),
        content: HASH,
        ...(isChanged ? { failure: ended } : {}),
    });
const ended = 'plugin contents changed; hook approval required';

it('finds the hash of Codex CLI, and leaves out what that does', async () => {
    expect(await check()).toBe(home.at(root));
    for (const name of [
        '__pycache__/x',
        'a/__pycache__/y',
        '.venv/z',
        'm.pyc',
        'p.egg-info/q',
    ])
        home.write(`${root}/${name}`, 'no');
    expect(await check()).toBe(home.at(root));
});

it.each<[string, () => unknown]>([
    ['a changed file', () => home.write(`${root}/a/b.txt`, 'ho\n')],
    ['a new file', () => home.write(`${root}/.git/HEAD`, '')],
    ['a new folder', () => mkdirSync(home.at(root, 'new'))],
    ['a file less', () => rmSync(home.at(root, 'a.txt'))],
    [
        'another name',
        () => renameSync(home.at(root, 'a.txt'), home.at(root, 'b.txt')),
    ],
    ['an update', () => home.write(`${folder}/1.0.1/a`, '')],
])('ends an approval with %s', async (_, change) => {
    change();
    await expect(check()).rejects.toThrow(ended);
});

it('ends an approval of a hook that is another now', async () => {
    await expect(check(true)).rejects.toThrow(ended);
});

it('ends an approval with a link in the plugin, or in its place', async () => {
    symlinkSync(home.at(root, 'a.txt'), home.at(root, 'link'));
    await expect(check()).rejects.toThrow(/has a link/);
    rmSync(home.at(root, 'link'));
    renameSync(home.at(root), home.at('store/y'));
    symlinkSync(home.at('store/y'), home.at(root));
    // Codex CLI doesn't take a link for a version either.
    expect(await check()).toBeUndefined();
    await expect(contentHash(home.at(root))).rejects.toThrow(/is none$/);
});

it('goes on with the same files in the folder of another version', async () => {
    put(`${folder}/2.0.0`);
    expect(await check()).toBe(home.at(folder, '2.0.0'));
});

it('finds no folder for a plugin that is gone', async () => {
    rmSync(home.at(folder), { recursive: true });
    expect(await check()).toBeUndefined();
});

it('has a limit for files and for their size', async () => {
    const limits = { bytes: 200, entries: 13 };
    expect(await contentHash(home.at(root), undefined, limits)).toBe(HASH);
    const less = (part: Partial<typeof limits>) =>
        contentHash(home.at(root), undefined, { ...limits, ...part });
    await expect(less({ bytes: 80 })).rejects.toThrow(/too large to check$/);
    await expect(less({ entries: 12 })).rejects.toThrow(/too many files/);
    // Just over the limit: Windows sets the space aside, although nothing is written.
    truncateSync(home.at(root, 'a.txt'), 2 ** 29 + 1);
    await expect(check()).rejects.toThrow(/too large to check$/);
});

it('lets opencode go on during a long check, and ends when told', async () => {
    const big = home.at(root, 'big');
    home.write(`${root}/big`, '');
    truncateSync(big, 2 ** 26);
    for (let index = 0; index < 6; index++)
        linkSync(big, home.at(root, `big${index}`));
    const start = performance.now();
    let last = start;
    let longest = 0;
    const timer = setInterval(() => {
        longest = Math.max(longest, performance.now() - last);
        last = performance.now();
    }, 1);
    await contentHash(home.at(root));
    clearInterval(timer);
    const end = performance.now();
    // All at once, the longest pause would be as long as the check.
    expect(Math.max(longest, end - last)).toBeLessThan((end - start) / 2);
    const controller = new AbortController();
    const going = contentHash(home.at(root), controller.signal);
    controller.abort(new Error('told'));
    await expect(going).rejects.toThrow('told');
});
