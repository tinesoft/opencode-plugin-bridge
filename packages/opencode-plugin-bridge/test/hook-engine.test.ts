import { setImmediate as turn } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { Engine, type Runner } from '../src/hooks/engine.ts';
import type { BridgedPlugin, HookDef, HookType } from '../src/types.ts';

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
