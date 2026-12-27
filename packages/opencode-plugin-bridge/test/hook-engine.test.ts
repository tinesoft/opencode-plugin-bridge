import { expect, it } from 'vitest';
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
