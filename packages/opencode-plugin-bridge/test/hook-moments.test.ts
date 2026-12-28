import type { Plugin } from '@opencode/plugin';
import { expect, it } from 'vitest';
import { HookMoments } from '../src/hooks/moments.ts';
import type { BridgedPlugin, HookDef } from '../src/types.ts';

// What opencode never does with the versions that `e2e/` runs, but must be safe all the same.

type Hook = (event: Record<string, unknown>) => Promise<void>;

const start = async (hook: Partial<HookDef>) => {
    const hooks: Record<string, Hook> = {};
    const on = (name: string, run: Hook) => {
        hooks[name] = run;
        return Promise.resolve();
    };
    const none = () => Promise.resolve();
    const context = {
        location: { directory: '/project' },
        agent: { transform: none },
        session: {
            hook: none,
            get: () => Promise.resolve({}),
            context: () => Promise.resolve([]),
        },
        permission: { hook: on },
        tool: { hook: on, transform: none, list: () => Promise.resolve([]) },
        event: {
            subscribe: async function* () {
                yield await new Promise<never>(() => undefined);
            },
        },
    };
    const plugin = {
        harness: 'claude',
        name: 'p',
        key: 'p@m',
        hooks: [
            {
                type: 'command',
                format: 'claude',
                directory: '/',
                handler: { command: 'true' },
                event: hook.moment,
                ...hook,
            },
        ],
        mcpServers: [],
        skippedServers: [],
        secrets: {},
    } as unknown as BridgedPlugin;
    const host = new HookMoments(
        context as unknown as Plugin.Context,
        () => [plugin],
        () => false,
        () => false,
    );
    await host.register();
    return { hooks, stop: () => host.stop() };
};

it.each([
    ['Write', 'deny'],
    ['Bash', 'ask'],
])(
    'refuses a patch that it cannot read when a PermissionRequest hook on %s is there: %s',
    async (matcher, expected) => {
        const { hooks, stop } = await start({
            moment: 'PermissionRequest',
            matcher,
            handler: { command: 'true', if: `${matcher}(*.env)` },
        });
        const call = { id: 'c', sessionID: 's', agent: 'build' };
        const patchText = '*** Begin Patch\n*** What: x\n*** End Patch';
        await hooks['execute.before']?.({
            ...call,
            tool: 'patch',
            input: { patchText },
        });
        const event = {
            ...call,
            action: 'edit',
            resources: ['a'],
            effect: 'ask',
            source: { type: 'tool', id: 'c' },
        };
        await hooks.evaluate?.(event);
        expect(event.effect).toBe(expected);
        await stop();
    },
);
