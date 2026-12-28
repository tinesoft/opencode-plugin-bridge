import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Plugin } from '@opencode/plugin';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HookMoments } from '../src/hooks/moments.ts';
import { nextBridge, startBridge } from '../src/hooks/next-bridge.ts';
import { Processes } from '../src/hooks/processes.ts';
import type { BridgedPlugin } from '../src/types.ts';
import { FakeHome } from './fake-home.ts';

// What becomes of what opencode is about to do, when it stops the bridge while a hook decides about that. A reload in
// the real one is in `e2e/`.

vi.mock('../src/codex-trust.ts', async (load) => ({
    ...(await load<typeof import('../src/codex-trust.ts')>()),
    approvedRoot: () => Promise.resolve('/'),
}));

type Event = Record<string, unknown>;
type Harness = BridgedPlugin['harness'];
type Host = Awaited<ReturnType<typeof start>>;

let home: FakeHome;
let warnings: string[];
beforeEach(() => {
    home = new FakeHome();
    warnings = [];
    vi.spyOn(console, 'warn').mockImplementation((text: string) => {
        warnings.push(text);
    });
});
afterEach(() => {
    vi.restoreAllMocks();
    home.remove();
});

/** Starts the bridge on a mock host, with a hook that says nothing for a long time. */
async function start(harness: Harness, moment: string, command?: string) {
    // The hooks run in the project, and each shell takes this name as it is.
    const mark = path.join(home.project, 'started');
    const plugin = {
        harness,
        name: 'p',
        key: 'p@m',
        hooks: [
            {
                type: 'command',
                format: harness === 'copilot' ? 'camel' : harness,
                directory: home.project,
                handler: { command: command ?? 'echo x > started; sleep 30' },
                event: moment,
                moment,
                ...(harness === 'codex' ? { approval: { key: 'k' } } : {}),
            },
        ],
        mcpServers: [],
        skippedServers: [],
        secrets: {},
        userConfig: {},
        root: home.project,
        data: home.at('data'),
    } as unknown as BridgedPlugin;
    const plugins = [plugin];
    const on: Record<string, ((event: Event) => Promise<void>)[]> = {};
    const add = (name: string, run: (event: Event) => Promise<void>) => {
        (on[name] ??= []).push(run);
        return Promise.resolve();
    };
    const none = () => Promise.resolve();
    const done: string[] = [];
    const does = (name: string) => () => {
        done.push(name);
        return Promise.resolve();
    };
    const context = {
        location: { directory: home.project },
        agent: { transform: none, list: () => Promise.resolve({ data: [] }) },
        session: {
            hook: add,
            get: () => Promise.resolve({ model: { id: 'm' } }),
            context: () => Promise.resolve([]),
            interrupt: does('interrupt'),
            synthetic: does('synthetic'),
        },
        permission: { hook: add, assert: does('ask') },
        mcp: { list: () => Promise.resolve({ data: [] }) },
        tool: { hook: add, transform: none, list: () => Promise.resolve([]) },
        event: {
            subscribe: async function* () {
                yield await new Promise<never>(() => undefined);
            },
        },
    };
    const host = new HookMoments(
        context as unknown as Plugin.Context,
        () => plugins,
        () => false,
        () => false,
    );
    await host.register();
    const run = async (name: string, event: Event) => {
        Object.assign(event, { sessionID: 's', agent: 'build' });
        for (const hook of on[name] ?? []) await hook(event);
    };
    const call = { id: 'c', tool: 'shell', input: { command: 'ls' } };
    const isStarted = async () => {
        while (!existsSync(mark))
            await new Promise((resolve) => setTimeout(resolve, 5));
    };
    return { host, plugin, plugins, run, call, isStarted, done };
}

const refused = async (doing: Promise<void>) =>
    doing.then(
        () => undefined,
        (error: Error) => error.message,
    );
const before = ({ run, call }: Host) => refused(run('execute.before', call));
const evaluate = async ({ run }: Host, more: Event) => {
    const event = { resources: ['x'], message: undefined, ...more } as Event;
    await run('evaluate', event);
    return event.effect === 'deny' ? String(event.message) : undefined;
};
/** Does something of opencode's, and returns why it was refused, if it was. */
const DOINGS: Record<string, (host: Host) => Promise<string | undefined>> = {
    call: before,
    'address in code': (host) =>
        evaluate(host, {
            action: 'webfetch',
            effect: 'allow',
            metadata: { url: 'http://x.test' },
            source: { type: 'tool', id: 'code' },
        }),
    permission: (host) => evaluate(host, { action: 'shell', effect: 'ask' }),
    prompt: ({ run }) => refused(run('prompt', { prompt: { text: 'p' } })),
    compaction: ({ run }) => refused(run('compaction', { system: [] })),
    'next step': async ({ run, call, done }) => {
        await run('execute.before', call);
        const result = { content: 'x', output: {}, metadata: {} };
        await run('execute.after', { ...call, status: 'completed', result });
        await run('experimental.step', { first: false, messages: [] });
        return done.includes('interrupt') ? warnings.join() : undefined;
    },
};
const HARNESSES = ['claude', 'copilot', 'codex'] as const;
const CASES = [
    ...HARNESSES.flatMap((harness) => [
        [harness, 'PreToolUse', 'call'] as const,
        [harness, 'PreToolUse', 'address in code'] as const,
        [harness, 'PermissionRequest', 'permission'] as const,
        [harness, 'UserPromptSubmit', 'prompt'] as const,
    ]),
    ['codex', 'SessionStart', 'prompt'] as const,
    ['claude', 'PreCompact', 'compaction'] as const,
    ['codex', 'PreCompact', 'compaction'] as const,
    ['claude', 'PostToolBatch', 'next step'] as const,
];

describe.each(CASES)('%s, %s: %s', (harness, moment, doing) => {
    it('is refused when the bridge stops before the hook has answered', async () => {
        const rig = await start(harness, moment);
        const end = DOINGS[doing]?.(rig);
        await rig.isStarted();
        await rig.host.stop();
        startBridge(home.project, [rig.plugin]);
        expect(await end).toContain(
            `The bridge stopped before the ${moment} hook of p@m had answered`,
        );
    });

    it('goes on when the next bridge has no hooks', async () => {
        const rig = await start(harness, moment);
        const end = DOINGS[doing]?.(rig);
        await rig.isStarted();
        await rig.host.stop();
        startBridge(home.project, [{ ...rig.plugin, hooks: [] }]);
        expect(await end).toBeUndefined();
    });
});

it.each(HARNESSES)(
    'does not make the model go on for %s because the bridge stops',
    async (harness) => {
        const rig = await start(harness, 'Stop');
        const end = rig.run('experimental.idle', { background: [] });
        await rig.isStarted();
        await rig.host.stop();
        await end;
        expect(rig.done).toEqual([]);
    },
);

it('refuses a call that the user can no longer be asked about', async () => {
    const asks = {
        hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'ask',
        },
    };
    const first = `echo '${JSON.stringify(asks)}'`;
    const rig = await start('claude', 'PreToolUse', first);
    const slow = (await start('copilot', 'PreToolUse')).plugin;
    rig.plugins.push(slow);
    const end = before(rig);
    await rig.isStarted();
    await rig.host.stop();
    // The one that holds the call up has no say any more, but the first has answered.
    startBridge(home.project, [rig.plugin]);
    expect(await end).toMatch(/stopped before you could be asked/);
    expect(rig.done).toEqual([]);
});

describe('the next bridge', () => {
    it('is heard by all that stopped in its folder', async () => {
        const waiting = [nextBridge('/a'), nextBridge('/a')];
        const other = nextBridge('/b', 20);
        startBridge('/a', []);
        expect(await Promise.all(waiting)).toEqual([[], []]);
        expect(await other).toBeUndefined();
    });

    it('is not waited for when there is none', async () => {
        const next = nextBridge('/a', 20);
        expect(await next).toBeUndefined();
        startBridge('/a', []);
    });
});

it('leaves nothing behind for a call after the stop', async () => {
    const rig = await start('claude', 'PreToolUse');
    await rig.host.stop();
    startBridge(home.project, [rig.plugin]);
    expect(await before(rig)).toContain('The bridge stopped');
    expect(existsSync(path.join(home.project, 'started'))).toBe(false);
});

it('ends what a hook started, too', async () => {
    const mark = path.join(home.project, 'beats');
    const beat = `setInterval(() => fs.appendFileSync(${JSON.stringify(mark)}, 'x'), 20)`;
    const parent = `child_process.spawn(process.execPath, ['-e', ${JSON.stringify(beat)}]); setInterval(() => {}, 1000)`;
    const processes = new Processes();
    const end = processes.run('p', {
        file: process.execPath,
        args: ['-e', parent],
        cwd: home.project,
        env: process.env,
        input: '',
        signal: new AbortController().signal,
    });
    const beats = () => (existsSync(mark) ? readFileSync(mark).length : 0);
    await vi.waitFor(() => expect(beats()).toBeGreaterThan(2), 20_000);
    processes.stop();
    await end;
    await vi.waitFor(async () => {
        const before = beats();
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(beats()).toBe(before);
    }, 20_000);
});
