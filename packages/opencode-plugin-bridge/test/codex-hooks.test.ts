import { createHash } from 'node:crypto';
import {
    chmodSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { contentHash } from '../src/codex-content.ts';
import { approvedRoot, baselineOf } from '../src/codex-trust.ts';
import { DECLARATIONS, HOOKS_FILE } from './codex-declarations.ts';
import { HASHES } from './codex-hashes.ts';
import { FakeHome } from './fake-home.ts';

let home: FakeHome;
let root: string;
beforeEach(() => {
    home = new FakeHome();
    root = home.codexPlugin('x');
});
afterEach(() => home.remove());

const PLACE = 'x@m:hooks/hooks.json';
/** An approval in the user's config, as Codex CLI writes one. */
const state = (key: string, fields: Record<string, unknown>) =>
    `[hooks.state."${key}"]\n${Object.entries(fields)
        .map(([name, value]) => `${name} = ${JSON.stringify(value)}\n`)
        .join('')}`;
const approved = (key: string, hash = HASHES[key]) =>
    state(`${PLACE}:${key}`, {
        trusted_hash: hash,
        trusted_content_hash: 'sha256:c',
    });
const X = '[plugins."x@m"]\n';
const found = () => {
    const [plugin] = home.discover().plugins;
    if (!plugin) throw new Error('not loaded');
    return plugin;
};
const command = (text: string) => ({
    hooks: [{ type: 'command', command: text }],
});
/** One hook on PreToolUse, whose hash is the first of those. */
const ECHO = { hooks: { PreToolUse: [command('echo')] } };
const FIRST = 'pre_tool_use:0:0';

it('has the hash of Codex CLI for each hook that is approved', () => {
    home.write(`${root}/hooks/hooks.json`, HOOKS_FILE).codex(
        X +
            Object.keys(HASHES)
                .map((key) => approved(key))
                .join(''),
    );
    const { hooks, skippedHooks, issues } = found();
    expect({ skippedHooks, issues }).toEqual({ skippedHooks: [], issues: [] });
    expect(hooks).toHaveLength(Object.keys(HASHES).length);
    expect(hooks.filter(({ approval }) => approval?.failure)).toEqual([]);
    expect(new Set(hooks.map(({ event }) => event))).toEqual(
        new Set(Object.keys(DECLARATIONS)),
    );
});

it('leaves out a hook that is not approved, and says where to do that', () => {
    home.write(`${root}/hooks/hooks.json`, ECHO).codex(X);
    const { hooks, skippedHooks, notCarriedOver } = found();
    expect(hooks).toEqual([]);
    expect(skippedHooks).toEqual([
        {
            id: 'PreToolUse',
            reason: 'not approved. Approve it in Codex CLI, with /hooks',
        },
    ]);
    expect(notCarriedOver).toEqual([]);
});

/** What becomes of the hook `echo` on PreToolUse, given the rest of the config. */
const echo = (config: string) => {
    home.write(`${root}/hooks/hooks.json`, ECHO).codex(X + config);
    const { hooks, skippedHooks } = found();
    return hooks.length ? hooks[0]?.approval : skippedHooks[0]?.reason;
};

it('keeps a hook that has changed since, so that it can count as a failed one', () => {
    expect(echo(approved(FIRST))).toEqual({
        key: `${PLACE}:${FIRST}`,
        folder: home.at('home/.codex/plugins/cache/m/x'),
        content: 'sha256:c',
    });
    expect(echo(approved(FIRST, 'sha256:0'))).toMatchObject({
        failure: 'plugin contents changed; hook approval required',
    });
});

it('leaves out one that the user turned off, approved or not', () => {
    const off = { enabled: false };
    const key = `${PLACE}:${FIRST}`;
    expect(echo(state(key, off))).toBe('disabled in Codex CLI');
    const both = { ...off, trusted_hash: HASHES[FIRST] };
    expect(echo(state(key, both))).toBe('disabled in Codex CLI');
    // As Codex CLI does, it ignores spaces around the key.
    expect(echo(state(` ${key} `, off))).toBe('disabled in Codex CLI');
});

it('needs the baseline of Codex CLI for an approval without a hash of the files', () => {
    const old = state(`${PLACE}:${FIRST}`, { trusted_hash: HASHES[FIRST] });
    expect(echo(old)).toMatch(/^it was approved by an older Codex CLI/);
    const store = home.at('home/.codex');
    const part = (text: string) => {
        const length = Buffer.alloc(8);
        length.writeUInt32LE(Buffer.byteLength(text));
        return Buffer.concat([length, Buffer.from(text)]);
    };
    const name = createHash('sha256')
        .update(part(path.join(store, 'config.toml')))
        .update(part('x@m'))
        .digest('hex');
    home.write(`home/.codex/.hook-trust/${name}`, 'sha256:old');
    expect(echo(old)).toMatchObject({ content: 'sha256:old' });
    expect(readdirSync(`${store}/.hook-trust`)).toEqual([name]);
    // One that was approved again doesn't need it.
    expect(echo(approved(FIRST))).toMatchObject({ content: 'sha256:c' });
});

it('does with every state of an approval what Codex CLI does', async () => {
    home.write(`${root}/hooks/hooks.json`, ECHO);
    const files = await contentHash(home.at(root));
    const hash = HASHES[FIRST] ?? '';
    const values = { good: hash, empty: '', other: 'sha256:0' };
    const hashes = { ...values, joined: `${hash}/${files}` };
    const contents = { ...values, good: files };
    const baseline = baselineOf(home.at('home/.codex/config.toml'), 'x@m');
    const put: Record<string, () => unknown> = {
        missing: () => undefined,
        good: () => home.write(baselineFile, files),
        other: () => home.write(baselineFile, 'sha256:0'),
        empty: () => home.write(baselineFile, ''),
        long: () => home.write(baselineFile, 'x'.repeat(100_000)),
        folder: () => mkdirSync(baseline, { recursive: true }),
        bytes: () => writeFileSync(baseline, Buffer.from([255])),
        unreadable: () => {
            home.write(baselineFile, files);
            chmodSync(baseline, 0);
        },
        dangling: () => symlinkSync('/nope/x', baseline),
    };
    const baselineFile = `home/.codex/.hook-trust/${path.basename(baseline)}`;
    const table = readFileSync(
        new URL('codex-approvals.txt', import.meta.url),
        'utf8',
    )
        .trim()
        .split('\n')
        .filter((line) => !line.startsWith('#'));
    const own: string[] = [];
    for (const row of table) {
        const [first = '', second = '', third = ''] = row.split(' ');
        // Root can read any file, and on Windows `chmod` takes nobody the right to read.
        if (
            third === 'unreadable' &&
            (process.platform === 'win32' || process.getuid?.() === 0)
        ) {
            own.push(row);
            continue;
        }
        const folder = path.dirname(baseline);
        rmSync(folder, { recursive: true, force: true });
        mkdirSync(folder, { recursive: true });
        put[third]?.();
        home.codex(
            X +
                state(`${PLACE}:${FIRST}`, {
                    ...(first === 'none'
                        ? {}
                        : { trusted_hash: hashes[first as 'good'] }),
                    ...(second === 'none'
                        ? {}
                        : { trusted_content_hash: contents[second as 'good'] }),
                }),
        );
        const approval = found().hooks[0]?.approval;
        const now =
            approval &&
            (await approvedRoot(approval).then(
                () => 'runs',
                () => 'fails',
            ));
        own.push([first, second, third, now ?? 'absent'].join(' '));
    }
    expect(table.length).toBeGreaterThan(90);
    // Codex CLI makes the missing baseline itself, and then trusts the files as they are. The bridge can't.
    const made = 'good none missing';
    expect(table).toContain(`${made} runs`);
    expect(own).toEqual(
        table.map((row) => (row === `${made} runs` ? `${made} absent` : row)),
    );
});

it('takes as space around a key what Codex CLI does', () => {
    const key = `${PLACE}:${FIRST}`;
    const hashes = { trusted_hash: HASHES[FIRST], trusted_content_hash: 'c' };
    expect(echo(state(`\u0085\u00a0${key}\u3000`, hashes))).toMatchObject({
        content: 'c',
    });
    expect(echo(state(`${key}\ufeff`, hashes))).toMatch(/^not approved/);
});

it.each(['project/.codex', 'managed'])(
    'takes no approval from %s',
    (folder) => {
        for (const file of ['config', 'managed_config', 'requirements'])
            home.write(`${folder}/${file}.toml`, approved(FIRST));
        expect(echo('')).toMatch(/^not approved/);
    },
);

it('runs no approved hook of a plugin that only a repository enables', () => {
    home.write(`${root}/hooks/hooks.json`, ECHO)
        .write('project/.codex/config.toml', X)
        .codex(approved(FIRST));
    expect(home.discover().plugins).toEqual([]);
});

const MANAGED = 'managed settings allow only their own hooks';
const OFF = 'the hooks feature is off in Codex CLI';
const BLOCKED = 'blocked by managed settings';
it.each([
    ['managed/requirements.toml', 'allow_managed_hooks_only = true', MANAGED],
    ['managed/requirements.toml', '[features]\nhooks = false', BLOCKED],
    ['managed/managed_config.toml', '[features]\nhooks = false', BLOCKED],
    ['managed/config.toml', '[features]\nhooks = false', OFF],
    ['managed/config.toml', '[features]\ncodex_hooks = false', OFF],
    ['project/.codex/config.toml', '[features]\nhooks = false', OFF],
])('obeys %s with %s', (file, text, reason) => {
    home.write(file, text);
    expect(echo(approved(FIRST))).toBe(reason);
});

it('lets the hooks run where the switches say so', () => {
    home.write('managed/config.toml', '[features]\nhooks = false')
        // It counts only among the requirements.
        .write('managed/managed_config.toml', 'allow_managed_hooks_only = true')
        .write('project/.codex/config.toml', 'allow_managed_hooks_only = true');
    const on = '[features]\nhooks = true\n';
    expect(echo(on + approved(FIRST))).toMatchObject({ content: 'sha256:c' });
    expect(echo(`[features]\ncodex_hooks = false\n${approved(FIRST)}`)).toBe(
        OFF,
    );
});

it.each([
    `[hooks]\nstate = "x"`,
    `[hooks.state."k"]\nenabled = "no"`,
    `[hooks.state."k"]\ntrusted_hash = 1`,
    `[hooks.state]\nk = "x"`,
])('loads nothing with a config that Codex CLI refuses: %s', (text) => {
    home.codex(`${X}\n${text}`);
    expect(home.discover().plugins).toEqual([]);
    expect(Object.values(home.reasons())[0]).toMatch(/^not a valid config/);
});

it('says why a hook can never run', () => {
    const on = (event: string, matcher: string, ...hooks: object[]) => ({
        [event]: [{ matcher, hooks }],
    });
    const run = { type: 'command', command: 'echo' };
    const call = { type: 'mcp_tool', server: 's', tool: 't' };
    const strict = { ...run, onFailure: 'block' };
    home.write(`${root}/hooks/hooks.json`, {
        hooks: {
            ...on('PreToolUse', '', { type: 'prompt' }, { type: 'agent' }),
            ...on('PreModelRequest', '', run, strict),
            ...on('SessionEnd', '', call, strict),
            ...on('PostToolUse', '(?=B)', run),
            ...on('Stop', '(?=B)', { ...strict, async: true }),
            ...on('PostCompact', '', { ...run, command: ' ' }),
            ...on('Unknown', '', run),
        },
    }).codex(X);
    const { hooks, skippedHooks, issues } = found();
    expect({ hooks, issues }).toEqual({ hooks: [], issues: [] });
    expect(skippedHooks.map(({ id, reason }) => `${id}: ${reason}`)).toEqual([
        'PreModelRequest: opencode has no such moment',
        'PreModelRequest: Codex CLI does not load it, since it cannot block',
        'PreToolUse (prompt): Codex CLI does not run prompt hooks',
        'PreToolUse (agent): Codex CLI does not run agent hooks',
        'PostToolUse: its matcher cannot be read',
        'PostCompact: it names nothing to run',
        'SessionEnd (mcp_tool): Codex CLI does not run mcp_tool hooks on this event',
        'SessionEnd: Codex CLI does not load it, since it cannot block',
        'Stop: Codex CLI does not load it, since it cannot block',
    ]);
});

it('never takes a number for another one', () => {
    const input = (number: string) => {
        const text = `{"hooks":{"Stop":[{"hooks":[{"type":"mcp_tool","server":"s","tool":"t","input":{"n":${number}}}]}]}}`;
        home.write(`${root}/hooks/hooks.json`, text).codex(X);
        return found().skippedHooks[0]?.reason;
    };
    expect(input('9007199254740993')).toMatch(/JavaScript cannot hold/);
    expect(input('1e999')).toMatch(/JavaScript cannot hold/);
    expect(input('0.10')).toMatch(/^not approved/);
    // Codex CLI takes nothing of a file with one of these, but does with a larger one.
    const refused = ['9223372036854775808', '18446744073709551615'];
    for (const number of refused) {
        expect(input(number)).toBeUndefined();
        expect(found().issues.join()).toContain('Codex CLI does not take');
    }
    for (const number of ['9223372036854775807', '-9223372036854775809'])
        expect(input(number)).toMatch(/JavaScript cannot hold/);
    expect(input('18446744073709551616')).toMatch(/^not approved/);
});

const places = (manifest: object) => {
    home.write(`${root}/.codex-plugin/plugin.json`, { name: 'x', ...manifest });
    const keys = ['a.json', 'b/c.json', 'hooks/hooks.json'];
    for (const file of keys)
        home.write(`${root}/${file}`, { hooks: { Stop: [command('echo')] } });
    keys.push('plugin.json#hooks[0]', 'plugin.json#hooks[1]');
    home.codex(
        X +
            keys
                .map((key) =>
                    state(`x@m:${key}:stop:0:0`, {
                        trusted_hash: HASHES['stop:0:0'],
                        trusted_content_hash: 'sha256:c',
                    }),
                )
                .join(''),
    );
    return found().hooks.map(({ approval }) =>
        approval?.key.replace(/^x@m:|:stop:0:0$/g, ''),
    );
};
const INLINE = { hooks: { Stop: [command('echo')] } };
const DEFAULT = ['hooks/hooks.json'];
it.each<[string, object, string[]]>([
    ['nothing', {}, DEFAULT],
    ['null', { hooks: null }, DEFAULT],
    ['no path', { hooks: [] }, DEFAULT],
    ['a path', { hooks: './a.json' }, ['a.json']],
    ['paths', { hooks: ['./a.json', './b/c.json'] }, ['a.json', 'b/c.json']],
    ['a bad path', { hooks: 'a.json' }, DEFAULT],
    ['a path that leads out', { hooks: './../a.json' }, DEFAULT],
    ['a missing file', { hooks: './gone.json' }, []],
    ['hooks', { hooks: INLINE }, ['plugin.json#hooks[0]']],
    [
        'lists of hooks',
        { hooks: [INLINE, INLINE] },
        ['plugin.json#hooks[0]', 'plugin.json#hooks[1]'],
    ],
    ['hooks without their wrapping', { hooks: INLINE.hooks }, DEFAULT],
    ['a mix', { hooks: ['./a.json', INLINE] }, DEFAULT],
])(
    'takes the hooks from where a manifest with %s has them',
    (_, m, expected) => {
        expect(places(m)).toEqual(expected);
    },
);

it('takes the hooks of an Agent Plugins package from its extensions only', () => {
    const standard = (hooks: unknown) => {
        home.write(`${root}/plugin.json`, {
            $schema:
                'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
            name: 'x',
            hooks: './a.json',
            extensions: { 'com.openai': { hooks } },
        });
        return places({});
    };
    expect(standard(undefined)).toEqual([]);
    expect(standard('./a.json')).toEqual(['a.json']);
    expect(standard(INLINE)).toEqual(['plugin.json#hooks[0]']);
});

it.each([
    ['a comment', `{ // x\n"hooks":{"Stop":[]}}`],
    ['another field', `{"version":1,"hooks":{}}`],
    ['a type that is not known', hooksWith({ type: 'http', url: 'x' })],
    ['a timeout as text', hooksWith({ timeout: '5' })],
    ['a fraction as timeout', hooksWith({ timeout: 1.5 })],
    ['null for a switch', hooksWith({ async: null })],
    ['null in an input', hooksWith({ type: 'mcp_tool', input: { a: null } })],
])('takes no hook from a file with %s', (_, text) => {
    home.write(`${root}/hooks/hooks.json`, text).codex(X);
    const { hooks, skippedHooks, issues } = found();
    expect([hooks, skippedHooks]).toEqual([[], []]);
    expect(issues).toHaveLength(1);
});

function hooksWith(fields: object): string {
    const base = { type: 'command', command: 'a', server: 's', tool: 't' };
    const good = { hooks: [{ ...base }] };
    return JSON.stringify({
        hooks: { Stop: [good, { hooks: [{ ...base, ...fields }] }] },
    });
}

it('loads nothing of a plugin with a hooks file beyond the limits', () => {
    home.write(
        `${root}/hooks/hooks.json`,
        `{"hooks":{},"description":"${'x'.repeat(2 ** 21)}"}`,
    ).codex(X);
    expect(home.reasons()['codex:x@m']).toMatch(/hooks\.json is over 2 MB$/);
    const deep = '['.repeat(500_000) + ']'.repeat(500_000);
    home.write(
        `${root}/hooks/hooks.json`,
        hooksWith({ more: 1 }).replace('1}', `${deep}}`),
    );
    expect(home.reasons()['codex:x@m']).toMatch(/is nested too deep$/);
});

it('runs the hooks of another harness without an approval in Codex CLI', () => {
    home.write(`${root}/hooks/hooks.json`, ECHO)
        .codex(X)
        .write('p/.claude-plugin/plugin.json', { name: 'x' })
        .write('p/hooks/hooks.json', ECHO)
        .claude({ 'x@m': [{ scope: 'user', installPath: home.at('p') }] });
    const { plugins } = home.discover();
    expect(plugins).toHaveLength(1);
    expect(plugins[0]?.hooks).toHaveLength(1);
    expect(plugins[0]?.skippedHooks).toEqual([]);
});

it('has none when the bridge options turn hooks off', () => {
    home.write(`${root}/hooks/hooks.json`, ECHO).codex(X + approved(FIRST));
    const [plugin] = home.discover({ hooks: false }).plugins;
    expect([plugin?.hooks, plugin?.skippedHooks]).toEqual([[], []]);
});

/** A plugin that the bridge refuses, for a file that has nothing to do with its hooks. */
const refuse = () => home.write(`${root}/skills/big/SKILL.md`, LONG);
const LONG = 'x'.repeat(2_100_000);
const WAY_OUT =
    'The user can turn x@m off or remove it in Codex CLI, or add "codex:x@m" to the option "disable" of the bridge.';
const TOO_LONG = /^nothing of it is loaded, since .* is over 2 MB$/;

it('keeps the approved hooks of a refused plugin as ones that fail', () => {
    const hooks = {
        hooks: { ...ECHO.hooks, Stop: [command('echo')] },
    };
    home.write(`${root}/hooks/hooks.json`, hooks).codex(X + approved(FIRST));
    refuse();
    const { plugins, guards, skipped } = home.discover();
    expect(plugins).toEqual([]);
    expect(skipped).toEqual([
        {
            harness: 'codex',
            key: 'x@m',
            reason: expect.stringMatching(TOO_LONG),
        },
    ]);
    expect(guards[0]?.hooks[0]?.approval?.wayOut).toBe(WAY_OUT);
    // The other one was never approved.
    expect(guards).toHaveLength(1);
    expect(guards[0]?.hooks).toEqual([
        expect.objectContaining({
            event: 'PreToolUse',
            approval: expect.objectContaining({
                key: `${PLACE}:${FIRST}`,
                failure: expect.stringMatching(TOO_LONG),
            }),
        }),
    ]);
    expect(guards[0]?.skills).toEqual([]);
});

it.each<[string, () => unknown]>([
    ['the manifest', () => home.write(MANIFEST(), { name: 'x', pad: LONG })],
    [
        'another hooks file',
        () =>
            home
                .write(MANIFEST(), {
                    name: 'x',
                    hooks: ['./hooks/hooks.json', './more.json'],
                })
                .write(`${root}/more.json`, LONG),
    ],
])('keeps them also when what is refused is %s', (_what, change) => {
    home.write(`${root}/hooks/hooks.json`, ECHO).codex(X + approved(FIRST));
    change();
    const { guards, skipped } = home.discover();
    expect(guards.flatMap(({ hooks }) => hooks)).toHaveLength(1);
    expect(skipped[0]?.reason).toMatch(TOO_LONG);
});
const MANIFEST = () => `${root}/.codex-plugin/plugin.json`;

it.each<[string, Parameters<FakeHome['discover']>[0], string]>([
    ['the hook', {}, `${approved(FIRST)}enabled = false\n`],
    ['the feature', {}, `${approved(FIRST)}[features]\nhooks = false\n`],
    ['hooks in the bridge', { hooks: false }, approved(FIRST)],
    ['the plugin in the bridge', { disable: ['x'] }, approved(FIRST)],
    ['Codex CLI in the bridge', { codex: false }, approved(FIRST)],
])('keeps none once the user turns off %s', (_what, options, config) => {
    for (const change of [
        refuse,
        // Then it isn't known which there are.
        () => home.write(`${root}/hooks/hooks.json`, LONG),
    ]) {
        home.write(`${root}/hooks/hooks.json`, ECHO).codex(X + config);
        change();
        const { guards, skipped } = home.discover(options);
        expect(guards).toEqual([]);
        expect(JSON.stringify(skipped)).not.toContain('approved');
    }
});

it('says that approved hooks are missing when their declaration cannot be read', () => {
    home.write(`${root}/hooks/hooks.json`, LONG).codex(X + approved(FIRST));
    expect(home.discover().guards).toEqual([]);
    expect(home.reasons()['codex:x@m']).toMatch(
        /hooks\.json is over 2 MB\. Hooks that you approved in Codex CLI are missing with it, and check nothing here$/,
    );
    home.codex(X);
    expect(home.reasons()['codex:x@m']).toMatch(TOO_LONG);
});

it('keeps the approved hooks of a plugin that a refused copy holds back', () => {
    home.write(`${root}/hooks/hooks.json`, ECHO)
        .codex(X + approved(FIRST))
        .write('p/.claude-plugin/plugin.json', { name: 'x' })
        .write('p/commands/c.md', LONG)
        .claude({ 'x@m': [{ scope: 'user', installPath: home.at('p') }] });
    const { plugins, guards } = home.discover();
    expect(plugins).toEqual([]);
    expect(guards.map(({ harness }) => harness)).toEqual(['codex']);
    expect(guards[0]?.hooks[0]?.approval?.failure).toMatch(
        /^its copy from Claude Code is refused/,
    );
    // The way out leaves Claude Code's copy alone.
    expect(guards[0]?.hooks[0]?.approval?.wayOut).toBe(WAY_OUT);
    expect(home.discover({ disable: ['codex:x@m'] }).guards).toEqual([]);
    // Once that copy loads, only its own hooks count.
    home.write('p/commands/c.md', 'x');
    expect(home.discover().guards).toEqual([]);
});
