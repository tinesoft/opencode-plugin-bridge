import {
    appendFileSync,
    existsSync,
    mkdirSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { baselineOf } from '../src/codex-trust.ts';
import { DECLARATIONS, HOOKS_FILE } from '../test/codex-declarations.ts';
import { HASHES } from '../test/codex-hashes.ts';
import { CodexRig, say } from './codex-rig.ts';
import type { Session } from './hooks-rig.ts';
import { PACKAGE, type Step } from './rig.ts';

// Hooks of Codex CLI: in the real one first, then the same in opencode (docs/adr/0007 and 0009).

const run = (command: string, more: object = {}) => ({
    type: 'command',
    command,
    ...more,
});
const hook = (event: string, command: string, more: object = {}) => ({
    [event]: [{ hooks: [run(command, more)] }],
});
const print = (value: unknown) => `printf '%s' '${JSON.stringify(value)}'`;
const tells = (hookEventName: string, fields: object) =>
    print({ hookSpecificOutput: { hookEventName, ...fields } });
const once = (command: string) =>
    `grep -q '"stop_hook_active":true' || { ${command}; }`;
const call = (tool: string, input: object | string): Step => [{ tool, input }];
const theirs = (cmd = 'echo RAN') => call('exec_command', { cmd });
const ours = (command = 'echo RAN') => call('shell', { command });
const names = ({ inputs }: Session) => inputs.map(({ name }) => name);
const given = ({ inputs }: Session, name: string) =>
    inputs.find((item) => item.name === name)?.input ?? {};
const BLOCK = { onFailure: 'block' };
const FAILED =
    'PreToolUse hook failed. This hook is configured to block continuation on failure';
const SERVER = {
    '.mcp.json': {
        mcpServers: {
            srv: {
                command: 'node',
                args: [`${PACKAGE}/e2e/hook-server.mjs`, '/dev/null'],
            },
        },
    },
};
const tool = (more: object = {}) => ({
    type: 'mcp_tool',
    server: 'srv',
    tool: 'echo',
    ...more,
});

const rig = new CodexRig({
    NODE_REPL_AUTH_TOKEN: 'private',
    CODEX_GUARDIAN_DECISIONS_API_KEY: 'private',
    KEPT: 'kept',
});
beforeAll(async () => {
    await rig.install({});
    await rig.startOpencode();
});
afterAll(() => rig.stop());

/** Puts approved hooks in the plugin. */
const put = async (
    hooks: object,
    files: Record<string, object | string> = {},
) => {
    rig.setHooks(hooks, files);
    await rig.approve();
    await rig.reload();
};
const both = async (
    hooks: object,
    cli: Step[],
    own: Step[],
    files: Record<string, object | string> = {},
) => {
    await put(hooks, files);
    return [await rig.inCli(...cli), await rig.inOpencode(...own)] as const;
};

/** Waits until the user is asked, and says no. Returns what for. */
const rejectNext = async (id: string): Promise<string> => {
    const route = `/api/session/${id}/permission`;
    for (;;) {
        const [first] = await rig.api<{ id: string; action: string }[]>(
            'GET',
            route,
        );
        if (first) {
            await rig.api('POST', `${route}/${first.id}/reply`, {
                decision: 'reject',
            });
            return first.action;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
};

describe('the trust in a hook', () => {
    it('has the hashes of the real CLI, for every type and field', async () => {
        rig.setHooks(HOOKS_FILE, SERVER);
        const listed = await rig.listHooks();
        const hashes = Object.fromEntries(
            listed.map(({ key, currentHash }) => [
                key.replace('demo@market:hooks/hooks.json:', ''),
                currentHash.split('/')[0],
            ]),
        );
        expect(hashes).toEqual(HASHES);
        expect(Object.keys(DECLARATIONS).length).toBeGreaterThan(10);
        // With both of the CLI's hashes in the config, none may count as changed, nor as not approved.
        await rig.approve();
        const { plugins } = JSON.parse(await rig.bridge('list', '--json'));
        const demo = plugins.find(
            ({ name }: { name: string }) => name === 'demo',
        );
        expect(demo.hooks).toHaveLength(listed.length);
        expect(
            demo.hooks.filter(({ failing }: { failing?: string }) => failing),
        ).toEqual([]);
        expect(demo.skippedHooks).toEqual([]);
    });

    it('is needed, and is only that of the user', async () => {
        const hooks = {
            PreToolUse: [
                { hooks: [run(`touch ${rig.root}/first`)] },
                { hooks: [run(`touch ${rig.root}/second`)] },
            ],
        };
        rig.setHooks(hooks);
        await rig.approve((key) => key.endsWith(':0:0'));
        await rig.reload();
        for (const session of [
            () => rig.inCli(theirs()),
            () => rig.inOpencode(ours()),
        ]) {
            await session();
            expect([rig.ran('first'), rig.ran('second')]).toEqual([
                true,
                false,
            ]);
        }
        const listed = await rig.bridge('list');
        expect(listed).toContain('hooks on PreToolUse\n');
        expect(listed).toContain(
            '- hook PreToolUse: not approved. Approve it in Codex CLI, with /hooks\n',
        );
    });

    it.each<[string, (config: string) => string, string | undefined]>([
        [
            'an old one of another hook',
            (config) =>
                config
                    .replace(/^trusted_content_hash.*\n/gm, '')
                    .replace(/^trusted_hash.*$/gm, 'trusted_hash = "sha256:0"'),
            undefined,
        ],
        [
            'an old one with an empty baseline',
            (config) => config.replace(/^trusted_content_hash.*\n/gm, ''),
            '',
        ],
        [
            'one with an empty hash of the files',
            (config) =>
                config.replace(
                    /^trusted_content_hash.*$/gm,
                    'trusted_content_hash = ""',
                ),
            undefined,
        ],
        ['a good one with a baseline that is no text', (config) => config, 'x'],
    ])('counts as a failed hook with %s', async (_what, change, baseline) => {
        rig.setHooks(hook('PreToolUse', `touch ${rig.root}/ran`, BLOCK));
        await rig.approve();
        writeFileSync(rig.config, change(readFileSync(rig.config, 'utf8')));
        const file = baselineOf(rig.config, 'demo@market');
        rmSync(path.dirname(file), { recursive: true, force: true });
        if (baseline !== undefined) {
            mkdirSync(path.dirname(file));
            writeFileSync(file, baseline && Buffer.from([255]));
        }
        await rig.reload();
        const own = await rig.inOpencode(ours());
        const cli = await rig.inCli(theirs());
        for (const { results } of [own, cli])
            expect(results.join()).toContain(FAILED);
        expect(rig.ran('ran')).toBe(false);
        rmSync(path.dirname(file), { recursive: true, force: true });
    });

    it.each(['the plugin', 'opencode'])(
        'starts no waiting hook once %s is off',
        async (what) => {
            const log = `${rig.root}/started`;
            rmSync(log, { force: true });
            const slow = run(`echo x >> ${log}; sleep 3`, { async: true });
            await put({
                PostToolUse: [
                    { hooks: Array.from({ length: 10 }, () => slow) },
                ],
            });
            await rig.inOpencode(ours());
            const count = () =>
                existsSync(log) ? readFileSync(log, 'utf8').length / 2 : 0;
            await vi.waitFor(() => expect(count()).toBe(8), 5000);
            if (what === 'opencode') rig.stopOpencode();
            else {
                const config = readFileSync(rig.config, 'utf8');
                const [head = '', rest = ''] = config.split(
                    '[plugins."demo@market"]\n',
                );
                writeFileSync(
                    rig.config,
                    `${head}[plugins."demo@market"]\n${rest.replace('enabled = true', 'enabled = false')}`,
                );
                await rig.reload();
                writeFileSync(rig.config, config);
            }
            await new Promise((resolve) => setTimeout(resolve, 4000));
            expect(count()).toBe(8);
            if (what === 'opencode') await rig.startOpencode();
        },
    );

    it('follows an approval of an older Codex CLI once that has its baseline', async () => {
        rig.setHooks(hook('PreToolUse', `touch ${rig.root}/ran`));
        await rig.approve();
        const config = readFileSync(rig.config, 'utf8');
        writeFileSync(
            rig.config,
            config.replace(/^trusted_content_hash.*\n/gm, ''),
        );
        const baselines = `${rig.root}/home/.codex/.hook-trust`;
        rmSync(baselines, { recursive: true, force: true });
        await rig.reload();
        await rig.inOpencode(ours());
        expect(rig.ran('ran')).toBe(false);
        expect(await rig.bridge('list')).toContain(
            '- hook PreToolUse: it was approved by an older Codex CLI',
        );
        expect(existsSync(baselines)).toBe(false);
        // The real one makes it on first use.
        await rig.inCli(theirs());
        expect(rig.ran('ran')).toBe(true);
        expect(existsSync(baselines)).toBe(true);
        await rig.reload();
        await rig.inOpencode(ours());
        expect(rig.ran('ran')).toBe(true);
    });

    it.each<[string, object, RegExp, RegExp]>([
        ['', {}, /RAN/, /^RAN/],
        [
            ', and blocks if it wants that',
            BLOCK,
            new RegExp(FAILED),
            new RegExp(`Command blocked by PreToolUse hook: ${FAILED}`),
        ],
    ])(
        'ends when a file of the plugin changes, also in a session%s',
        async (_what, more, inCli, inOpencode) => {
            const mark = hook('PreToolUse', `touch ${rig.root}/ran`, more);
            await put(mark);
            // Both have started, and have found the hook. Then the model has it changed.
            const change = `echo x > ${rig.store}/new`;
            const cli = await rig.inCli(theirs(change), theirs());
            expect(rig.ran('ran')).toBe(true);
            expect(cli.results.at(-1)).toMatch(inCli);
            await put(mark);
            const id = await rig.newSession();
            await rig.goOn(id, ours());
            expect(rig.ran('ran')).toBe(true);
            await rig.goOn(id, ours(change));
            expect(rig.ran('ran')).toBe(true);
            const own = await rig.goOn(id, ours());
            expect(rig.ran('ran')).toBe(false);
            expect(own.results.at(-1)).toMatch(inOpencode);
            expect(await rig.bridge('list')).toContain(
                '! hook PreToolUse: the plugin has changed since you approved it',
            );
        },
    );

    describe('of a plugin that the bridge refuses for its size', () => {
        const LONG = 'x'.repeat(2.1 * 2 ** 20);
        const skill = `---\nname: new\ndescription: d\n---\n${LONG}`;
        const manifest = { name: 'demo', version: '1.0.0', pad: LONG };
        const WAY_OUT =
            'The user can turn demo@market off or remove it in Codex CLI, or add "codex:demo@market" to the option "disable" of the bridge.';
        const REFUSED = ` The bridge refuses the plugin of this hook, so the hook cannot run. ${WAY_OUT}`;
        /** Approves a hook, and changes the plugin afterwards. */
        const refused = async (
            event: string,
            more: object = BLOCK,
            file = 'skills/new/SKILL.md',
            content: object | string = skill,
        ) => {
            rig.setHooks(hook(event, `touch ${rig.root}/ran`, more));
            await rig.approve();
            rig.write(
                path.relative(rig.root, path.join(rig.store, file)),
                content,
            );
            await rig.reload();
        };

        it.each<[string, object, object | string | undefined, RegExp]>([
            ['a skill', BLOCK, undefined, new RegExp(FAILED)],
            ['the manifest', BLOCK, manifest, new RegExp(FAILED)],
            ['a skill, if it does not block', {}, undefined, /RAN/],
        ])(
            'counts as a failed one: %s',
            async (_what, more, content, expected) => {
                await refused(
                    'PreToolUse',
                    more,
                    ...((content
                        ? ['.codex-plugin/plugin.json', content]
                        : []) as [string, object]),
                );
                const cli = await rig.inCli(theirs());
                const own = await rig.inOpencode(ours());
                for (const { results } of [cli, own])
                    expect(results.join()).toMatch(expected);
                expect(rig.ran('ran')).toBe(false);
                const list = await rig.bridge('list');
                const blocks = more === BLOCK;
                // As in Codex CLI, such a reason goes without its last dot.
                expect(own.results.join().endsWith(REFUSED.slice(0, -1))).toBe(
                    blocks,
                );
                expect(list.includes(`and blocks. ${WAY_OUT}`)).toBe(blocks);
                expect(list).toMatch(
                    /- demo@market \(codex\): nothing of it is loaded, since .* is over 2 MB\n {4}! hook PreToolUse: you approved it in Codex CLI, so it counts as a hook that fails/,
                );
            },
        );

        it('replaces the result of a call', async () => {
            await refused('PostToolUse');
            const text =
                'PostToolUse hook failed. This hook is configured to block continuation on failure.';
            expect((await rig.inCli(theirs())).results).toEqual([text]);
            expect((await rig.inOpencode(ours())).results).toEqual([
                text + REFUSED,
            ]);
        });

        it.each(['UserPromptSubmit', 'SessionStart'])(
            'stops a prompt: %s',
            async (event) => {
                await refused(event);
                expect((await rig.inCli()).requests).toEqual([]);
                await expect(rig.inOpencode()).rejects.toThrow('500');
            },
        );

        it('is named as missing when nobody can read which there are', async () => {
            const file = {
                description: LONG,
                hooks: hook('PreToolUse', 'true', BLOCK),
            };
            await refused('PreToolUse', BLOCK, 'hooks/hooks.json', file);
            expect((await rig.inCli(theirs())).results.join()).toContain(
                FAILED,
            );
            // A known limit.
            expect((await rig.inOpencode(ours())).results.join()).toMatch(
                /^RAN/,
            );
            expect(await rig.bridge('list')).toMatch(
                /hooks\.json is over 2 MB\. Hooks that you approved in Codex CLI are missing/,
            );
        });
    });
});

describe('hooks of Codex CLI', () => {
    it('run at the same moments, with the same fields', async () => {
        const events = [
            ...['SessionStart', 'UserPromptSubmit', 'PreToolUse'],
            ...['PostToolUse', 'Stop'],
        ];
        const hooks = Object.assign(
            {},
            ...events.map((event) =>
                hook(event, rig.record(event), { includeWorkspaceRoots: true }),
            ),
        );
        const [cli, own] = await both(
            hooks,
            [
                call('exec_command', { cmd: 'echo RAN', workdir: '/usr' }),
                theirs('exit 3'),
                'done',
            ],
            [
                call('shell', { command: 'echo RAN', workdir: '/usr' }),
                ours('exit 3'),
                'done',
            ],
        );
        const order = [
            ...['SessionStart', 'UserPromptSubmit', 'PreToolUse'],
            ...['PostToolUse', 'PreToolUse', 'PostToolUse', 'Stop'],
        ];
        expect(names(cli)).toEqual(order);
        expect(names(own)).toEqual(order);
        for (const event of events)
            expect(Object.keys(given(own, event)).sort(), event).toEqual(
                Object.keys(given(cli, event)).sort(),
            );
        for (const session of [cli, own]) {
            expect(given(session, 'PreToolUse')).toMatchObject({
                hook_event_name: 'PreToolUse',
                // The folder of the call. The hook itself runs in the project.
                cwd: '/usr',
                tool_name: 'Bash',
                workspace_roots: [rig.project],
            });
            expect(given(session, 'PreToolUse').tool_input).toEqual({
                command: 'echo RAN',
            });
            expect(
                String(given(session, 'PostToolUse').tool_response),
            ).toContain('RAN');
            expect(given(session, 'Stop')).toMatchObject({
                stop_hook_active: false,
                last_assistant_message: 'done',
            });
            expect(given(session, 'SessionStart')).toMatchObject({
                source: 'startup',
                cwd: rig.project,
            });
            expect(given(session, 'UserPromptSubmit').prompt).toBe('hi');
        }
        expect(given(cli, 'SessionStart').model).toBe('stub');
        expect(given(own, 'SessionStart').model).toBe('m');
    });

    it('get the folders of their plugin, in their text and environment', async () => {
        const data = `${rig.root}/home/.codex/plugins/data/demo-market`;
        const command = `${rig.record('x')}; echo '\${PLUGIN_ROOT}|\${CLAUDE_PLUGIN_DATA}|'"$PWD" > ${rig.root}/text`;
        await put(hook('PreToolUse', command));
        for (const session of [
            () => rig.inCli(theirs()),
            () => rig.inOpencode(ours()),
        ]) {
            const { inputs } = await session();
            const env = inputs[0]?.env.split('\n') ?? [];
            for (const variable of [
                `PLUGIN_ROOT=${rig.store}`,
                `CLAUDE_PLUGIN_ROOT=${rig.store}`,
                `PLUGIN_DATA=${data}`,
                `CLAUDE_PLUGIN_DATA=${data}`,
            ])
                expect(env).toContain(variable);
            expect(env.join()).not.toContain('CLAUDE_PROJECT_DIR');
            expect(env).toContain('KEPT=kept');
            expect(env.join()).not.toContain('=private');
            expect(readFileSync(`${rig.root}/text`, 'utf8').trim()).toBe(
                `${rig.store}|${data}|${rig.project}`,
            );
        }
    });

    it('see a change of a file as a patch, by three names', async () => {
        await put({
            PreToolUse: ['Write', 'Edit', 'apply_patch', 'Bash'].map(
                (matcher) => ({ matcher, hooks: [run(rig.record(matcher))] }),
            ),
        });
        const add = (file: string) =>
            `*** Begin Patch\n*** Add File: ${file}\n+one\n*** End Patch`;
        const cli = await rig.inCodex(
            ['-c', 'model="gpt-5.5"'],
            call('apply_patch', add('a.txt')),
        );
        const own = await rig.inOpencode(
            call('write', { path: 'b.txt', content: 'one\n' }),
        );
        for (const [session, file] of [
            [cli, 'a.txt'],
            [own, 'b.txt'],
        ] as const) {
            expect(names(session).sort()).toEqual([
                ...['Edit', 'Write', 'apply_patch'],
            ]);
            expect(given(session, 'Write')).toMatchObject({
                tool_name: 'apply_patch',
                tool_target_is_remote: false,
            });
            expect(
                (
                    given(session, 'Write').tool_input as { command: string }
                ).command.trim(),
            ).toBe(add(file));
        }
    });

    it('run for a subagent, with its own id', async () => {
        const events = [
            ...['SessionStart', 'SubagentStart', 'SubagentStop'],
            ...['UserPromptSubmit', 'Stop'],
        ];
        const hooks = Object.assign(
            {},
            ...events.map((event) => hook(event, rig.record(event))),
        );
        await put(hooks);
        const cli = await rig.inCli(
            [
                {
                    tool: 'spawn_agent',
                    namespace: 'multi_agent_v1',
                    input: { message: 'SUBTASK' },
                },
            ],
            // Codex CLI ends with the turn, so that has to outlast the subagent: ten seconds at most.
            theirs(
                `for i in $(seq 100); do ls '${rig.records}' | grep -q 'SubagentStop.*in$' && break; sleep 0.1; done`,
            ),
        );
        const ended = await rig.inOpencode(
            call('subagent', {
                agent: 'general',
                description: 'd',
                prompt: 'SUBTASK',
            }),
        );
        // It runs in the background, so the turn that started it can end first.
        await vi.waitFor(
            () =>
                expect(
                    rig.inputs().map(({ name }) => name),
                    'the hooks that ran in opencode',
                ).toContain('SubagentStop'),
            20_000,
        );
        const own = { ...ended, inputs: rig.inputs() };
        for (const session of [cli, own]) {
            // There can be one more turn, once the model is told that the subagent has ended.
            const seen = names(session).sort();
            if (seen[2] === 'Stop') seen.splice(2, 1);
            expect(seen).toEqual([
                ...['SessionStart', 'Stop', 'SubagentStart', 'SubagentStop'],
                ...['UserPromptSubmit', 'UserPromptSubmit'],
            ]);
            const start = given(session, 'SubagentStart');
            expect(start.agent_id).toBe(
                given(session, 'SubagentStop').agent_id,
            );
            expect(start.agent_id).not.toBe(start.session_id);
            expect(start.session_id).toBe(given(session, 'Stop').session_id);
        }
        for (const event of ['SubagentStart', 'SubagentStop'])
            expect(Object.keys(given(own, event)).sort(), event).toEqual(
                Object.keys(given(cli, event)).sort(),
            );
    });

    it('run around a compaction, for an interruption and at the end', async () => {
        const events = [
            ...['PreCompact', 'PostCompact', 'SessionStart'],
            ...['Interrupt', 'SessionEnd'],
        ];
        await put(
            Object.assign(
                {},
                ...events.map((event) => hook(event, rig.record(event))),
            ),
        );
        const cli = await rig.inApp(
            ['one', 'two', theirs('sleep 20')],
            async ({ call: ask, until }, threadId) => {
                const start = () => ask('turn/start', say(threadId));
                await start();
                await until('turn/completed');
                await ask('thread/compact/start', { threadId });
                await until('turn/completed');
                await start();
                await until('turn/completed');
                const { turn } = await start();
                await until('item/started');
                await new Promise((resolve) => setTimeout(resolve, 700));
                await ask('turn/interrupt', {
                    threadId,
                    turnId: (turn as { id: string }).id,
                });
                await until('turn/completed');
            },
        );
        const id = await rig.newSession();
        // opencode takes a summary only in the form of its template.
        await rig.goOn(id, 'one', '## Objective\n- x\n\n## Next Move\n1. y');
        const seen: Session['inputs'] = [];
        const before = await rig.busySince(id);
        await rig.api('POST', `/api/session/${id}/compact`, {});
        await rig.untilIdle(id, before);
        await vi.waitFor(
            () =>
                expect(rig.inputs().map(({ name }) => name)).toEqual([
                    'SessionStart',
                    'PreCompact',
                    'PostCompact',
                    'SessionStart',
                ]),
            5000,
        );
        const compacted = rig.inputs();
        await rig.goOn(id, 'two');
        const busy = await rig.busySince(id);
        void rig.goOn(id, 'HANG').catch(() => undefined);
        while ((await rig.busySince(id)) === busy)
            await new Promise((resolve) => setTimeout(resolve, 30));
        await new Promise((resolve) => setTimeout(resolve, 500));
        await rig.api('POST', `/api/session/${id}/interrupt`, {});
        while (!rig.inputs().some(({ name }) => name === 'Interrupt'))
            await new Promise((resolve) => setTimeout(resolve, 30));
        const all = [...seen, ...compacted, ...rig.inputs()];
        await rig.api('DELETE', `/api/session/${id}`);
        while (!rig.inputs().some(({ name }) => name === 'SessionEnd'))
            await new Promise((resolve) => setTimeout(resolve, 30));
        const own = {
            ...cli,
            inputs: [...all, ...rig.inputs()],
        };
        for (const event of events)
            expect(Object.keys(given(own, event)).sort(), event).toEqual(
                Object.keys(given(cli, event)).sort(),
            );
        for (const session of [cli, own]) {
            const sources = session.inputs
                .filter(({ name }) => name === 'SessionStart')
                .map(({ input }) => input.source);
            expect(new Set(sources)).toEqual(new Set(['startup', 'compact']));
            expect(given(session, 'PreCompact').trigger).toBe('manual');
            expect(given(session, 'SessionEnd').reason).toBe('other');
        }
    });

    it('are asked before the user is, and can only refuse', async () => {
        const denies = tells('PermissionRequest', {
            decision: { behavior: 'deny', message: 'WHY' },
        });
        await put(hook('PermissionRequest', `${rig.record('ask')}; ${denies}`));
        const cli = await rig.inApp(
            [
                call('exec_command', {
                    cmd: 'echo RAN',
                    sandbox_permissions: 'require_escalated',
                    justification: 'because',
                }),
            ],
            async ({ call: ask, until }, threadId) => {
                await ask('turn/start', say(threadId));
                await until('turn/completed');
            },
            { approvalPolicy: 'on-request', sandbox: 'read-only' },
        );
        expect(cli.results.join()).toContain('WHY');
        expect(given(cli, 'ask')).toMatchObject({
            tool_name: 'Bash',
            tool_input: { command: 'echo RAN', description: 'because' },
        });
        expect(given(cli, 'ask')).not.toHaveProperty('tool_use_id');

        rig.stopOpencode();
        const rule = { action: 'shell', resource: '*', effect: 'ask' };
        await rig.startOpencode(PACKAGE, { permissions: [rule] });
        await rig.reload();
        const own = await rig.inOpencode(ours());
        expect(own.results.join()).toContain('WHY');
        // opencode's model gives no reason for a command.
        expect(given(own, 'ask').tool_input).toEqual({ command: 'echo RAN' });
        expect(given(own, 'ask')).not.toHaveProperty('tool_use_id');
        // In Codex CLI, a hook can also allow the call unasked. Here the user's rule stays.
        await put(
            hook(
                'PermissionRequest',
                tells('PermissionRequest', { decision: { behavior: 'allow' } }),
            ),
        );
        const id = await rig.newSession();
        const session = rig.goOn(id, ours());
        await rejectNext(id);
        expect((await session).results.join()).not.toContain('RAN');
        rig.stopOpencode();
        await rig.startOpencode();
    });
});

describe('the answer of a Codex CLI hook', () => {
    const denied = (why: string) =>
        new RegExp(`Command blocked by PreToolUse hook: ${why}$`, 'm');
    const RUNS = /RAN/;
    it.each<[string, string, object, RegExp]>([
        ['refuses', 'echo WHY. >&2; exit 2', {}, denied('WHY')],
        [
            'refuses with JSON',
            tells('PreToolUse', {
                permissionDecision: 'deny',
                permissionDecisionReason: 'WHY',
            }),
            {},
            denied('WHY'),
        ],
        [
            'changes the input',
            tells('PreToolUse', {
                permissionDecision: 'allow',
                updatedInput: { command: 'echo CHANGED' },
            }),
            {},
            /CHANGED/,
        ],
        [
            'changes the input to what is none',
            tells('PreToolUse', {
                permissionDecision: 'allow',
                updatedInput: { foo: 1 },
            }),
            {},
            /hook returned updatedInput without string field `command`/,
        ],
        ['is missing', '/nope/x', {}, RUNS],
        ['ends with 1', 'exit 1', {}, RUNS],
        ['ends with 2 and no reason', 'exit 2', {}, RUNS],
        ['is killed', 'kill -9 $$', {}, RUNS],
        ['takes too long', 'sleep 9', { timeout: 1 }, RUNS],
        ['prints broken JSON', 'echo "{x}"', {}, RUNS],
        ['prints text', 'echo hi', BLOCK, RUNS],
        ['is missing, and blocks', '/nope/x', BLOCK, denied(FAILED)],
        ['ends with 1, and blocks', 'exit 1', BLOCK, denied(FAILED)],
        ['is killed, and blocks', 'kill -9 $$', BLOCK, denied(FAILED)],
        [
            'takes too long, and blocks',
            'sleep 9',
            { ...BLOCK, timeout: 1 },
            denied(FAILED),
        ],
        ['prints broken JSON, and blocks', 'echo "{x}"', BLOCK, denied(FAILED)],
        [
            'asks, which is a failure',
            tells('PreToolUse', { permissionDecision: 'ask' }),
            BLOCK,
            denied(FAILED),
        ],
    ])('before a tool call: %s', async (_what, command, more, expected) => {
        for (const { results } of await both(
            hook('PreToolUse', command, more),
            [theirs()],
            [ours()],
        ))
            expect(results.join()).toMatch(expected);
    });

    it.each<[string, () => object, RegExp]>([
        [
            'before a tool call',
            () =>
                hook(
                    'PreToolUse',
                    tells('PreToolUse', { additionalContext: 'NOTE' }),
                ),
            /NOTE/,
        ],
        [
            'after one',
            () =>
                hook(
                    'PostToolUse',
                    tells('PostToolUse', { additionalContext: 'NOTE' }),
                ),
            /NOTE/,
        ],
        [
            'with the prompt',
            () => hook('UserPromptSubmit', 'echo NOTE'),
            /NOTE/,
        ],
        ['at the start', () => hook('SessionStart', 'echo NOTE'), /NOTE/],
        [
            'at the end, which makes the model go on',
            () => hook('Stop', once('echo NOTE >&2; exit 2')),
            /<hook_prompt hook_run_id="[^"]+">NOTE<\/hook_prompt>/,
        ],
    ])('adds text for the model %s', async (_when, hooks, expected) => {
        for (const { texts } of await both(
            hooks(),
            [theirs(), 'done'],
            [ours(), 'done'],
        ))
            expect(texts.join('\n')).toMatch(expected);
    });

    it('replaces the result of a call', async () => {
        for (const { results } of await both(
            hook('PostToolUse', 'echo INSTEAD >&2; exit 2'),
            [theirs()],
            [ours()],
        )) {
            expect(results.join()).toContain('INSTEAD');
            expect(results.join()).not.toContain('RAN');
        }
    });

    it.each<[string, () => object]>([
        ['a prompt', () => hook('UserPromptSubmit', 'echo no >&2; exit 2')],
        ['a start', () => hook('SessionStart', print({ continue: false }))],
    ])('stops %s, and the model is not asked', async (_what, hooks) => {
        await put(hooks());
        expect((await rig.inCli()).requests).toEqual([]);
        await expect(rig.inOpencode()).rejects.toThrow('500');
        expect(rig.model.requests.filter(({ tools }) => tools?.length)).toEqual(
            [],
        );
        expect(rig.log).toContain('a hook refused the prompt');
    });
});

describe('mcp_tool hooks of Codex CLI', () => {
    const say = (fields: object) =>
        JSON.stringify({
            hookSpecificOutput: { hookEventName: 'PreToolUse', ...fields },
        });
    const DENY = say({
        permissionDecision: 'deny',
        permissionDecisionReason: 'WHY ${tool_input.command}',
    });
    const RUNS = /RAN/;
    it.each<[string, object, RegExp]>([
        ['refuse', { input: { say: DENY } }, /hook: WHY echo RAN$/m],
        ['fail', { input: { mode: 'failed' } }, RUNS],
        [
            'fail, and block',
            { ...BLOCK, input: { mode: 'failed' } },
            /hook failed/,
        ],
        ['name no server', { server: 'nope', ...BLOCK }, /hook failed/],
        ['lack a field', { ...BLOCK, input: { a: '${b}' } }, /hook failed/],
        [
            'take too long',
            { ...BLOCK, timeout: 2, input: { mode: 'hang' } },
            /hook failed/,
        ],
    ])('%s', async (_what, more, expected) => {
        for (const { results } of await both(
            { PreToolUse: [{ matcher: 'Bash', hooks: [tool(more)] }] },
            [theirs()],
            [ours()],
            SERVER,
        ))
            expect(results.join()).toMatch(expected);
    });

    it('are not run for a server that the user wants to be asked about', async () => {
        await put(
            {
                PreToolUse: [
                    {
                        matcher: 'Bash',
                        hooks: [tool({ input: { say: DENY } })],
                    },
                ],
            },
            SERVER,
        );
        appendFileSync(
            rig.config,
            '\n[plugins."demo@market".mcp_servers.srv]\ndefault_tools_approval_mode = "prompt"\n',
        );
        await rig.reload();
        // Codex CLI itself never asks for a hook's call. The bridge does.
        expect((await rig.inCli(theirs())).results.join()).toContain('WHY');
        const id = await rig.newSession();
        const session = rig.goOn(id, ours());
        expect(await rejectNext(id)).toContain('echo');
        expect((await session).results.join()).toMatch(RUNS);
    });
});
