import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setImmediate as turn } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
    Engine,
    type Outcome,
    type Payload,
    type Runner,
} from '../src/hooks/engine.ts';
import type { BridgedPlugin, HookDef, HookType } from '../src/types.ts';
import { GOOD_TIME } from './good-time.ts';

// What happens when the bridge itself fails around a hook (docs/adr/0007).

const fail = () => Promise.reject(new Error('broken s3cret'));
const runners = Object.fromEntries(
    ['command', 'http', 'mcp_tool', 'prompt', 'agent'].map((type) => [
        type,
        fail as Runner,
    ]),
) as Record<HookType, Runner>;

const run = async (
    hook: Partial<HookDef>,
    given: Partial<Record<HookType, Runner>> = runners,
) => {
    const warnings: string[] = [];
    const harness = hook.format === 'claude' ? 'claude' : 'copilot';
    const whole = {
        moment: 'PreToolUse',
        event: 'PreToolUse',
        type: 'command',
        directory: '/p',
        ...hook,
        handler: { command: 'x', ...hook.handler },
    } as HookDef;
    const owner = {
        harness,
        key: 'p@m',
        hooks: [whole],
        secrets: { token: 's3cret' },
        userConfig: {},
    } as unknown as BridgedPlugin;
    const engine = new Engine(
        () => [owner],
        '/project',
        {},
        (text) => warnings.push(text),
        given,
    );
    const moment = { name: whole.moment, sessionID: 's' };
    const outcome = await engine.run(owner, whole, moment, () => ({}));
    return { ...outcome, warnings };
};

it.each<[HookType]>([['command'], ['http'], ['mcp_tool']])(
    'refuses for a %s hook of Claude Code only if that wants it',
    async (type) => {
        const plain = await run({ format: 'claude', type });
        expect(plain.block).toBeUndefined();
        expect(plain.warnings.join()).toContain('failed: broken ***');
        const handler = { onFailure: 'block' };
        const strict = await run({ format: 'claude', type, handler });
        expect(strict.block).toContain('failed; blocking because onFailure');
        expect(strict.block).not.toContain('s3cret');
    },
);

it.each(['PreToolUse', 'PermissionRequest'] as const)(
    'refuses for a hook of Copilot CLI on %s',
    async (moment) => {
        for (const format of ['camel', 'pascal'] as const)
            expect((await run({ format, moment })).block).toBeDefined();
    },
);

it('does the same for a type that it cannot run', async () => {
    const none = { command: undefined } as never;
    const handler = { onFailure: 'block' };
    const claude = await run({ format: 'claude', handler }, none);
    expect(claude.block).toContain('blocking because onFailure');
    expect((await run({ format: 'camel' }, none)).block).toBeDefined();
});

describe('a hook that has yet to start', () => {
    type Harness = BridgedPlugin['harness'];
    /** A plugin with hooks that go on until they are told to end. */
    const setUp = (harness: Harness, count: number) => {
        const started: string[] = [];
        const ends: (() => void)[] = [];
        const make = (names: string[]): BridgedPlugin => {
            const hooks = names.map((name) => ({
                event: 'PreToolUse',
                moment: 'PreToolUse',
                type: 'command',
                format: harness === 'copilot' ? 'camel' : harness,
                directory: '/p',
                handler: { command: name, async: harness === 'codex' },
                ...(harness === 'codex' ? { approval: { key: name } } : {}),
            }));
            const fields = { harness, key: 'p@m', hooks, secrets: {} };
            return { ...fields, userConfig: {} } as unknown as BridgedPlugin;
        };
        const names = Array.from({ length: count }, (_, index) => `h${index}`);
        let plugins = [make(names)];
        const command: Runner = (_, { handler }, __, { signal }) => {
            started.push(String(handler.command));
            return new Promise((resolve) => {
                ends.push(() => resolve({}));
                signal.addEventListener('abort', () => resolve({}));
            });
        };
        const engine = new Engine(
            () => plugins,
            '/project',
            {},
            () => undefined,
            { command },
        );
        /** What the bridge does once it has read the stores again. */
        const refresh = (next: BridgedPlugin[]) => {
            plugins = next;
            engine.keepOnly(next);
        };
        const settle = async () => {
            for (let index = 0; index < 5; index++) await turn();
        };
        const finish = async () => {
            ends.splice(0).forEach((end) => end());
            await settle();
        };
        return { engine, started, names, make, refresh, settle, finish };
    };
    const moment = { name: 'PreToolUse', sessionID: 's' };

    it('waits for one of eight places', async () => {
        const { engine, started, names, settle, finish } = setUp('codex', 10);
        await engine.codex(moment, () => ({}));
        await settle();
        expect(started).toEqual(names.slice(0, 8));
        await finish();
        expect(started).toEqual(names);
        engine.stop();
    });

    type Rig = ReturnType<typeof setUp>;
    const WAYS: [string, (rig: Rig) => void][] = [
        ['its plugin is off', ({ refresh }) => refresh([])],
        ['hooks are off', ({ refresh, make }) => refresh([make([])])],
        [
            'its plugin was off for a while',
            ({ refresh, make, names }) => {
                refresh([]);
                refresh([make(names)]);
            },
        ],
        ['the engine has stopped', ({ engine }) => engine.stop()],
    ];
    it.each<[string, (rig: Rig) => void]>([
        ...WAYS,
        [
            'its own entry is off',
            ({ refresh, make, names }) => refresh([make(names.slice(0, 8))]),
        ],
    ])('never does for Codex CLI once %s', async (_way, change) => {
        const rig = setUp('codex', 10);
        await rig.engine.codex(moment, () => ({}));
        await rig.settle();
        change(rig);
        await rig.finish();
        expect(rig.started).toEqual(rig.names.slice(0, 8));
        rig.engine.stop();
    });

    it.each(WAYS)(
        'never does for Copilot CLI once %s',
        async (_way, change) => {
            const rig = setUp('copilot', 2);
            const all = rig.engine.copilot(
                () => moment,
                () => ({}),
            );
            await rig.settle();
            change(rig);
            await rig.finish();
            await all;
            expect(rig.started).toEqual(['h0']);
            rig.engine.stop();
        },
    );

    it.each(['claude', 'copilot', 'codex'] as const)(
        'never does for %s when that happens while its input is made',
        async (harness) => {
            for (const [, change] of WAYS) {
                const rig = setUp(harness, 1);
                const payload = async () => {
                    await turn();
                    change(rig);
                    return {};
                };
                if (harness === 'copilot')
                    await rig.engine.copilot(() => moment, payload);
                else await rig.engine[harness](moment, payload);
                await rig.settle();
                expect(rig.started).toEqual([]);
                rig.engine.stop();
            }
        },
    );
});

describe('a hook that has not answered when the bridge stops', () => {
    type Harness = BridgedPlugin['harness'];
    type Next = BridgedPlugin[] | undefined;
    const HARNESSES = ['claude', 'copilot', 'codex'] as const;
    /** A plugin with two hooks. The first goes on until it is told to end, and the second never says anything. */
    const setUp = (harness: Harness, name: string, handler: object = {}) => {
        const make = (count = 2, key = 'p@m'): BridgedPlugin =>
            ({
                harness,
                key,
                hooks: ['h0', 'h1'].slice(0, count).map((command) => ({
                    event: name,
                    moment: name,
                    type: 'command',
                    format: harness === 'copilot' ? 'camel' : harness,
                    directory: '/p',
                    handler: { command, ...handler },
                    ...(harness === 'codex'
                        ? { approval: { key: command } }
                        : {}),
                })),
                secrets: {},
                userConfig: {},
            }) as unknown as BridgedPlugin;
        const started: string[] = [];
        const command: Runner = (_, hook, __, { signal }) => {
            started.push(String(hook.handler.command));
            return new Promise((resolve) => {
                if (hook.handler.command === 'h1') resolve({});
                signal.addEventListener('abort', () => resolve({}));
            });
        };
        let tell: (next: Next) => void = () => undefined;
        const next = new Promise<Next>((resolve) => (tell = resolve));
        let plugins = [make()];
        const engine = new Engine(
            () => plugins,
            '/project',
            {},
            () => undefined,
            { command },
            () => next,
        );
        const refresh = (now: BridgedPlugin[]) => {
            plugins = now;
            engine.keepOnly(now);
        };
        const later: Outcome[] = [];
        const run = async (
            payload: Payload = () => ({}),
        ): Promise<Outcome[]> => {
            const moment = { name, sessionID: 's' };
            const keep = (outcome: Outcome) => void later.push(outcome);
            if (harness === 'claude')
                return engine.claude(moment, payload, keep);
            if (harness === 'codex')
                return (await engine.codex(moment, payload, keep)).outcomes;
            const outcomes: Outcome[] = [];
            await engine.copilot(
                () => moment,
                payload,
                (outcome) => Boolean(outcomes.push(outcome)),
            );
            return outcomes;
        };
        return { engine, make, started, tell, refresh, run, later };
    };
    const reasons = (outcomes: Outcome[]) =>
        outcomes.flatMap(({ block }) => block ?? []);
    const WHY = /^The bridge stopped before the PreToolUse hook of p@m/;

    it.each(HARNESSES)('refuses the call for %s', async (harness) => {
        const { engine, run, started, tell } = setUp(harness, 'PreToolUse');
        const running = run();
        await turn();
        engine.stop();
        tell(undefined);
        const said = reasons(await running);
        expect(said[0]).toMatch(WHY);
        // The second had answered, but where it waited for the first.
        expect(said).toHaveLength(harness === 'copilot' ? 2 : 1);
        expect(started).toEqual(harness === 'copilot' ? ['h0'] : ['h0', 'h1']);
    });

    it.each(HARNESSES)(
        'refuses it for %s when its input was still being made, or not yet',
        async (harness) => {
            const { engine, run, started, tell } = setUp(harness, 'PreToolUse');
            tell(undefined);
            const during = await run(async () => {
                await turn();
                engine.stop();
                return {};
            });
            expect(reasons(during)).toHaveLength(2);
            const asked: unknown[] = [];
            const after = await run((hook) => {
                asked.push(hook);
                return {};
            });
            expect(reasons(after)).toHaveLength(2);
            expect([...started, ...asked]).toEqual([]);
        },
    );

    // The options of the bridge can only change with a new one, which says what is on then.
    type Rig = ReturnType<typeof setUp>;
    it.each<[string, (rig: Rig) => Next, boolean]>([
        ['has it', ({ make }) => [make()], true],
        ['has no plugins', () => [], false],
        ['has another plugin', ({ make }) => [make(2, 'q@m')], false],
        ['has no hooks', ({ make }) => [make(0)], false],
    ])('asks the next bridge, which %s', async (_what, next, isRefused) => {
        for (const harness of HARNESSES) {
            const rig = setUp(harness, 'PreToolUse');
            const running = rig.run();
            await turn();
            rig.engine.stop();
            rig.tell(next(rig));
            expect(reasons(await running).length > 0).toBe(isRefused);
        }
    });

    it('knows the hooks of Codex CLI by their own entry', async () => {
        const rig = setUp('codex', 'PreToolUse');
        const running = rig.run(async () => {
            await turn();
            rig.engine.stop();
            return {};
        });
        rig.tell([rig.make(1)]);
        expect((await running).map(({ block }) => typeof block)).toEqual([
            'string',
            'undefined',
        ]);
    });

    it.each(HARNESSES)(
        'says nothing for %s when it was turned off before',
        async (harness) => {
            const { engine, run, refresh, tell } = setUp(harness, 'PreToolUse');
            const running = run();
            await turn();
            refresh([]);
            engine.stop();
            tell(undefined);
            expect(reasons(await running)).toEqual([]);
        },
    );

    it('says nothing when its own entry was turned off before', async () => {
        const rig = setUp('codex', 'PreToolUse');
        const running = rig.run();
        await turn();
        rig.refresh([{ ...rig.make(), hooks: rig.make().hooks.slice(1) }]);
        rig.engine.stop();
        rig.tell(undefined);
        expect(reasons(await running)).toEqual([]);
    });

    it.each<[Harness, string[], string[]]>([
        [
            'claude',
            [
                ...['PreToolUse', 'PermissionRequest', 'UserPromptSubmit'],
                ...['PreCompact', 'PostToolBatch'],
            ],
            [
                ...['PostToolUse', 'PostToolUseFailure', 'Stop'],
                ...['SubagentStop', 'SubagentStart', 'SessionStart'],
                ...['SessionEnd', 'Notification', 'PostCompact', 'Interrupt'],
            ],
        ],
        [
            'copilot',
            ['PreToolUse', 'PermissionRequest', 'UserPromptSubmit'],
            [
                ...['PostToolUse', 'PreMcpToolCall', 'PreCompact', 'Stop'],
                ...['SubagentStop', 'SessionStart', 'SubagentStart'],
            ],
        ],
        [
            'codex',
            [
                ...['PreToolUse', 'PermissionRequest', 'UserPromptSubmit'],
                ...['PreCompact', 'SessionStart', 'SubagentStart'],
            ],
            [
                ...['PostToolUse', 'PostCompact', 'Stop', 'SubagentStop'],
                ...['Interrupt', 'SessionEnd'],
            ],
        ],
    ])(
        'counts for %s only where a hook can refuse',
        async (harness, refusing, others) => {
            for (const name of [...refusing, ...others]) {
                const { engine, run, tell } = setUp(harness, name);
                const running = run();
                await turn();
                engine.stop();
                // The others don't wait for the next bridge.
                if (refusing.includes(name)) tell(undefined);
                const said = reasons(await running).length > 0;
                expect([name, said]).toEqual([name, refusing.includes(name)]);
            }
        },
    );

    it.each<[Harness, object]>([
        ['claude', { async: true }],
        ['claude', { asyncRewake: true }],
        ['codex', { async: true }],
    ])(
        'does not count for %s when nothing waits for it: %j',
        async (harness, handler) => {
            const rig = setUp(harness, 'PreToolUse', handler);
            expect(await rig.run()).toEqual([]);
            await turn();
            rig.engine.stop();
            for (let index = 0; index < 5; index++) await turn();
            expect(reasons(rig.later)).toEqual([]);
            expect(rig.later).toHaveLength(2);
        },
    );
});

describe.runIf(process.platform !== 'win32')(
    'the first line of a script that is not executable',
    () => {
        let folder: string;
        beforeEach(() => {
            folder = mkdtempSync(path.join(tmpdir(), 'bridge-'));
        });
        afterEach(() => rmSync(folder, { recursive: true }));
        /** Starts a script by `echo`, which prints how it was called. */
        const start = async (line: string) => {
            const file = path.join(folder, 'x');
            writeFileSync(file, `${line}\necho '{}'\n`);
            const { warnings, ...outcome } = await run(
                {
                    format: 'camel',
                    handler: { exec: file, timeoutSec: 20 },
                },
                {},
            );
            return { warnings: warnings.join(), outcome };
        };

        // There in both Linux and macOS, unlike `/bin/false`.
        it.each([
            ['no more than a program', '#!/usr/bin/false'],
            ['spaces and an end of Windows', '#! \t/usr/bin/false \t\r'],
            ['an argument', '#!/usr/bin/env false'],
            ['spaces around that', '#!/usr/bin/env \t false  \t'],
        ])('can have %s', async (_what, line) => {
            expect((await start(line)).warnings).toContain('code 1');
        });

        it.each([
            ['many spaces', `#!/usr/bin/false a${' '.repeat(200_000)}b`],
            [
                'a program without an end',
                `#!/${'a'.repeat(100_000)}\r/usr/bin/false`,
            ],
        ])('is read in good time with %s', async (_what, line) => {
            const before = performance.now();
            await start(line);
            expect(performance.now() - before).toBeLessThan(GOOD_TIME);
        });
    },
);
