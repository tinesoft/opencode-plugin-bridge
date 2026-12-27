import { chmodSync, statSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HookRig } from './hooks-rig.ts';

// What each harness does with a hook that fails, and that opencode does the same (docs/adr/0007).

const command = (text: string, more: object = {}) => ({
    type: 'command',
    command: text,
    ...more,
});
const bash = (text = 'echo RAN') => [
    { tool: 'Bash', input: { command: text, description: 'd' } },
];
const lower = (text = 'echo RAN') => [
    { tool: 'bash', input: { command: text, description: 'd' } },
];
const shell = (text = 'echo RAN') => [
    { tool: 'shell', input: { command: text } },
];
const print = (value: unknown) => `printf '%s' '${JSON.stringify(value)}'`;
const decide = (permissionDecision: string, more: object = {}) =>
    print({
        hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision,
            ...more,
        },
    });

describe('a command hook of Claude Code that fails before a tool call', () => {
    const rig = new HookRig('claude');
    beforeAll(async () => {
        await rig.install({});
        await rig.startOpencode();
    });
    afterAll(() => rig.stop());

    const RUNS = /^RAN/;
    const block = { onFailure: 'block' };
    it.each<[string, object, RegExp]>([
        ['is missing', command('/nope/x'), RUNS],
        [
            'is missing, started directly',
            command('/nope/x', { args: [] }),
            RUNS,
        ],
        ['ends with 1', command('exit 1'), RUNS],
        ['ends with 3', command('exit 3'), RUNS],
        ['is killed', command('kill -9 $$'), RUNS],
        [
            'takes too long, although it had refused',
            command(`${decide('deny')}; sleep 9`, { timeout: 1 }),
            RUNS,
        ],
        ['prints broken JSON', command('echo "{x}"'), RUNS],
        ['prints text', command('echo hi'), RUNS],
        ['prints an unknown decision', command(decide('nope')), RUNS],
        [
            'ends with 1, but refused',
            command(
                `${decide('deny', { permissionDecisionReason: 'WHY' })}; exit 1`,
            ),
            /^PreToolUse:Bash hook error: WHY$/,
        ],
        [
            'ends with 2',
            command('echo ERR >&2; exit 2'),
            /^PreToolUse:Bash hook error: \[echo ERR >&2; exit 2\]: ERR\n+This hook comes from the demo@market plugin\.$/,
        ],
        [
            'ends with 2, but allowed',
            command(`${decide('allow')}; exit 2`),
            /^PreToolUse:Bash hook error: .*No stderr output/,
        ],
        [
            'leaves its output open after it allowed',
            command(`${decide('allow')}; sleep 9 &`),
            /^PreToolUse:Bash hook error: /,
        ],
        [
            'is missing, and wants that to block',
            command('/nope/x', block),
            /^PreToolUse:Bash hook error: \[\/nope\/x\]: failed; blocking because onFailure is "block"/,
        ],
        [
            'ends with 1, and wants that to block',
            command('exit 1', block),
            /failed; blocking because onFailure is "block"/,
        ],
        [
            'takes too long, and wants that to block',
            command('sleep 9', { ...block, timeout: 1 }),
            /timed out; blocking because onFailure is "block"$/,
        ],
        [
            'prints broken JSON, and wants that to block',
            command('echo "{x}"', block),
            /failed; blocking because onFailure is "block"/,
        ],
        [
            'prints text, and wants failures to block',
            command('echo x', block),
            RUNS,
        ],
        [
            'has an option of the user in its shell command',
            command('echo ${user_config.x}', block),
            /failed; blocking because onFailure is "block"/,
        ],
    ])('%s', async (_what, handler, expected) => {
        rig.setHooks({ PreToolUse: [{ hooks: [handler] }] });
        expect((await rig.inCli(bash())).results).toEqual([
            expect.stringMatching(expected),
        ]);
        await rig.reload();
        expect((await rig.inOpencode(shell())).results).toEqual([
            expect.stringMatching(expected),
        ]);
    });
});

describe('a command hook of Copilot CLI that fails before a tool call', () => {
    const rig = new HookRig('copilot');
    beforeAll(async () => {
        await rig.install({});
        await rig.startOpencode();
    });
    afterAll(() => rig.stop());

    const RUNS = /^RAN/;
    const ERRORED =
        /Denied by preToolUse hook from "demo@market" \(hook errored\)/;
    const allow = print({ permissionDecision: 'allow' });
    it.each<[string, object, RegExp]>([
        ['is missing', { command: '/nope/x' }, ERRORED],
        ['is missing, started directly', { exec: '/nope/x' }, ERRORED],
        ['has no command for this system', { windows: 'x' }, ERRORED],
        ['ends with 1', { command: 'exit 1' }, ERRORED],
        ['ends with 1, but allowed', { command: `${allow}; exit 1` }, ERRORED],
        ['ends with 3', { command: 'exit 3' }, ERRORED],
        [
            'ends with 2',
            { command: 'echo ERR >&2; exit 2' },
            /Denied by preToolUse hook: hook exited with code 2/,
        ],
        ['is killed', { command: 'kill -9 $$' }, ERRORED],
        ['has no folder to run in', { command: 'true', cwd: 'nope' }, ERRORED],
        [
            'takes too long, although it had refused',
            {
                command: `${print({ permissionDecision: 'deny' })}; sleep 9`,
                timeoutSec: 1,
            },
            RUNS,
        ],
        ['prints broken JSON', { command: 'echo "{x}"' }, RUNS],
        ['prints text', { command: 'echo hi' }, RUNS],
        [
            'prints an unknown decision',
            { command: print({ permissionDecision: 'nope' }) },
            RUNS,
        ],
        [
            'refuses',
            { command: print({ permissionDecision: 'deny' }) },
            /Denied by preToolUse hook: No reason provided/,
        ],
        [
            'has a matcher that is no pattern',
            { command: 'exit 1', matcher: '(' },
            RUNS,
        ],
    ])('%s', async (_what, entry, expected) => {
        rig.setHooks({ preToolUse: [entry] });
        expect((await rig.inCli(lower())).results).toEqual([
            expect.stringMatching(expected),
        ]);
        await rig.reload();
        expect((await rig.inOpencode(shell())).results).toEqual([
            expect.stringMatching(expected),
        ]);
    });

    it('is a script that is not executable, and works', async () => {
        const script = {
            'check.sh': '#!/bin/sh\necho \'{"permissionDecision":"deny"}\'',
        };
        const hooks = { preToolUse: [{ command: '${PLUGIN_ROOT}/check.sh' }] };
        const denied = [expect.stringContaining('No reason provided')];
        rig.setHooks(hooks, script);
        await rig.reload();
        const file = `${rig.root}/market/demo/check.sh`;
        chmodSync(file, 0o644);
        const { results } = await rig.inOpencode(shell());
        expect(results).toEqual(denied);
        // The CLI changes the file, which the bridge doesn't.
        expect(statSync(file).mode & 0o777).toBe(0o644);
        expect((await rig.inCli(lower())).results).toEqual(denied);
    });
});
