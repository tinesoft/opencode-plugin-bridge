import { readFileSync, rmSync } from 'node:fs';
import type { Plugin } from '@opencode/plugin';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { contentHash } from '../src/codex-content.ts';
import { loadCodexPlugin } from '../src/codex-plugin.ts';
import { HookMoments } from '../src/hooks/moments.ts';
import type { BridgedPlugin, McpServerDef } from '../src/types.ts';
import { FakeHome } from './fake-home.ts';

/** How long each hash of a plugin's files takes, and how many there were. */
const hashing = vi.hoisted(() => ({ ms: 0, count: 0 }));
vi.mock('../src/codex-content.ts', async (load) => {
    const real = await load<typeof import('../src/codex-content.ts')>();
    const slow: typeof real.contentHash = async (...given) => {
        hashing.count++;
        await new Promise((resolve) => setTimeout(resolve, hashing.ms));
        return real.contentHash(...given);
    };
    return { ...real, contentHash: slow };
});

// A store that changes while a hook is about to run, and hooks that run at once. The rest is in `e2e/`.

type Event = Record<string, unknown>;
type Hook = (event: Event) => Promise<void>;
type Handler = Record<string, unknown>;

let home: FakeHome;
let root: string;
let warnings: string[];
let stop: () => Promise<void>;
beforeEach(() => {
    home = new FakeHome();
    root = home.codexPlugin('x');
    warnings = [];
    hashing.ms = 0;
    stop = () => Promise.resolve();
    vi.spyOn(console, 'warn').mockImplementation((text: string) => {
        warnings.push(text);
    });
});
afterEach(async () => {
    await stop();
    vi.restoreAllMocks();
    home.remove();
});

const change = () => home.write(`${root}/new`, 'x');
const ENDED = 'plugin contents changed; hook approval required';
const STRICT = { onFailure: 'block' };
const BLOCKED =
    'PreToolUse hook failed. This hook is configured to block continuation on failure';

/** Approves the hooks of the plugin as they are now. The hashes are compared with Codex CLI's elsewhere. */
async function approve(): Promise<void> {
    const plugin = loadCodexPlugin(home.at(root), 'x', () => false);
    const content = await contentHash(home.at(root));
    const states = plugin?.declaredHooks.hooks.map(
        ({ place, hash }) =>
            `[hooks.state."x@m:${place}"]\ntrusted_hash = "${hash}"\ntrusted_content_hash = "${content}"\n`,
    );
    home.codex(`[plugins."x@m"]\n${states?.join('')}`);
}

/** Starts the bridge's hooks on a mock host, with approved ones. */
async function start(
    hooks: Record<string, Handler[]>,
    given: {
        /** Runs when opencode is asked for the session, or for its MCP servers. */
        onSession?: () => void;
        onServers?: () => void;
        /** The user wants to be asked for each call. */
        asks?: boolean;
        /** What opencode's own rules say for the call of a hook. */
        effect?: string;
        /** The agent of the session has limits, as one of a plugin. So the bridge's own agent calls for it. */
        isLimited?: boolean;
        harness?: 'claude';
    } = {},
) {
    home.write(`${root}/hooks/hooks.json`, {
        hooks: Object.fromEntries(
            Object.entries(hooks).map(([event, handlers]) => [
                event,
                handlers.map((handler) => ({
                    hooks: [{ type: 'command', ...handler }],
                })),
            ]),
        ),
    });
    await approve();
    const [found] = home.discover().plugins;
    if (!found) throw new Error('not loaded');
    const server = { id: 'x:srv', config: {} } as McpServerDef;
    const plugin: BridgedPlugin = {
        ...found,
        mcpServers: [server],
        ...(given.harness
            ? {
                  harness: given.harness,
                  hooks: found.hooks.map((hook) => ({
                      ...hook,
                      format: 'claude' as const,
                      handler: { ...hook.handler, server: 'plugin:x:srv' },
                  })),
              }
            : {}),
    };
    const on: Record<string, Hook[]> = {};
    const add = (name: string, run: Hook) => {
        (on[name] ??= []).push(run);
        return Promise.resolve();
    };
    const allowed = { action: '*', resource: '*', effect: 'allow' };
    const none = () => Promise.resolve();
    const run = async (name: string, event: Event) => {
        for (const hook of on[name] ?? []) await hook(event);
        return event;
    };
    /** What the user's server was called with, and what the bridge said to it. */
    const called: Event[] = [];
    const tool = {
        name: 'echo',
        options: { namespace: 'x_srv' },
        execute: async (input: Event, { id, agent }: Event) => {
            const { effect } = await run('evaluate', {
                sessionID: 's',
                agent,
                action: 'x_srv_echo',
                resources: ['*'],
                effect: given.effect ?? 'ask',
                source: { type: 'tool', id },
            });
            called.push({ ...input, effect });
            return { content: String(input.answer ?? '') };
        },
    };
    const context = {
        location: { directory: home.project },
        agent: {
            transform: (change: (editor: object) => void) => {
                change({
                    get: () => ({}),
                    update: (_: string, set: (info: object) => void) =>
                        set({
                            permissions: [allowed],
                        }),
                });
                return Promise.resolve();
            },
            list: () =>
                Promise.resolve({
                    data: [{ id: 'build', permissions: [allowed] }],
                }),
        },
        session: {
            hook: add,
            get: () => {
                given.onSession?.();
                return Promise.resolve({ model: { id: 'm' } });
            },
            context: () => Promise.resolve([]),
        },
        permission: { hook: add },
        mcp: {
            list: () => {
                given.onServers?.();
                return Promise.resolve({
                    data: [{ name: 'x:srv', status: { status: 'connected' } }],
                });
            },
        },
        tool: {
            hook: add,
            transform: none,
            list: () => Promise.resolve([tool]),
        },
        event: {
            subscribe: async function* () {
                yield await new Promise<never>(() => undefined);
            },
        },
    };
    const host = new HookMoments(
        context as unknown as Plugin.Context,
        () => [plugin],
        () => given.isLimited === true,
        () => given.asks === true,
    );
    await host.register();
    stop = () => host.stop();
    const call = { id: 'c', sessionID: 's', agent: 'build', tool: 'shell' };
    return {
        run,
        called,
        shell: async (command = 'ls') =>
            (await run('execute.before', { ...call, input: { command } }))
                .input,
        prompt: () => run('prompt', { sessionID: 's', prompt: { text: 'p' } }),
    };
}

const says = (answer: object) => ({
    command: `echo '${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...answer } })}'`,
});
const denies = (permissionDecisionReason: string) =>
    says({ permissionDecision: 'deny', permissionDecisionReason });
/** A command that refuses, in the shell of each system. PowerShell has no `>&2`. */
const refuses = (reason: string) => ({
    command: `echo '${reason}' >&2; exit 2`,
    commandWindows: `[Console]::Error.WriteLine('${reason}'); exit 2`,
});
const rewrites = (command: string, delay = 0) => ({
    command: `sleep ${delay}; ${
        says({ permissionDecision: 'allow', updatedInput: { command } }).command
    }`,
});

it('runs an approved hook, which can refuse a call', async () => {
    const { shell } = await start({
        PreToolUse: [refuses('no.')],
    });
    await expect(shell()).rejects.toThrow(
        /^Command blocked by PreToolUse hook: no$/,
    );
});

it('takes the code of a program that the command ends with', async () => {
    // PowerShell makes 1 of any other code, and the call would go on.
    home.write(`${root}/guard.mjs`, "console.error('no'); process.exit(2);");
    const { shell } = await start({
        PreToolUse: [{ command: 'node "${PLUGIN_ROOT}/guard.mjs"' }],
    });
    await expect(shell()).rejects.toThrow(/hook: no$/);
});

it('gives a hook no credential that Codex CLI keeps to itself', async () => {
    vi.stubEnv('NODE_REPL_AUTH_TOKEN', 'one');
    vi.stubEnv('codex_guardian_decisions_api_key', 'two');
    vi.stubEnv('KEPT', 'three');
    const { shell } = await start({
        PreToolUse: [
            {
                command: 'env >&2; exit 2',
                commandWindows:
                    'Get-ChildItem env: | % { [Console]::Error.WriteLine($_.Name + "=" + $_.Value) }; exit 2',
            },
        ],
    });
    const { message } = await shell().then(
        () => new Error('not refused'),
        (error: Error) => error,
    );
    vi.unstubAllEnvs();
    expect(message).toContain('KEPT=three');
    expect(message).not.toMatch(/AUTH_TOKEN|guardian/);
});

it('counts a hook whose approval has ended as one that fails', async () => {
    const { shell } = await start({ PreToolUse: [refuses('no')] });
    change();
    expect(await shell()).toEqual({ command: 'ls' });
    expect(warnings.join()).toContain(ENDED);
    // The same files again are the approved ones.
    rmSync(home.at(root, 'new'));
    await expect(shell()).rejects.toThrow(/hook: no$/);
});

it('refuses the call then, if the hook wants that', async () => {
    const mark = home.at('ran');
    const guard = { command: `echo x > '${mark}'`, ...STRICT };
    const { shell } = await start({ PreToolUse: [guard] });
    await shell();
    rmSync(mark);
    change();
    await expect(shell()).rejects.toThrow(
        `Command blocked by PreToolUse hook: ${BLOCKED}`,
    );
    expect(() => readFileSync(mark)).toThrow();
});

it('looks at the files right before the start of a command', async () => {
    // The last thing that opencode is asked for the input of the hook.
    let asked = 0;
    const { shell } = await start(
        { PreToolUse: [{ command: 'exit 0', ...STRICT }] },
        { onSession: () => void (++asked === 2 && change()) },
    );
    await expect(shell()).rejects.toThrow(BLOCKED);
    expect(asked).toBeGreaterThan(1);
});

it('runs none of a plugin that is gone', async () => {
    const { shell } = await start({
        PreToolUse: [{ command: 'exit 1', ...STRICT }],
    });
    await expect(shell()).rejects.toThrow(BLOCKED);
    rmSync(home.at(root, '..'), { recursive: true });
    warnings = [];
    expect(await shell()).toEqual({ command: 'ls' });
    expect(warnings).toEqual([]);
});

const TOOL = { type: 'mcp_tool', server: 'srv', tool: 'echo' };

it('looks at the files right before the call of a server', async () => {
    const answer = '{"decision":"block","reason":"no"}';
    const hook = { ...TOOL, ...STRICT, input: { answer } };
    let isChanging = false;
    const { shell, called } = await start(
        { PreToolUse: [hook] },
        { effect: 'allow', onServers: () => void (isChanging && change()) },
    );
    await expect(shell()).rejects.toThrow(/hook: no$/);
    expect(called).toEqual([{ answer, effect: 'allow' }]);
    isChanging = true;
    await expect(shell()).rejects.toThrow(BLOCKED);
    expect(called).toHaveLength(1);
});

// opencode asks for a call of the bridge's own agent, and knows what the user always allows.
const WAYS = [undefined, 'claude' as const].flatMap((harness) => [
    { harness, isLimited: true, effect: 'ask' },
    { harness, isLimited: true, effect: 'allow' },
    { harness, isLimited: false, effect: 'allow' },
]);
it.each(WAYS)(
    'never passes an approval that the user wants: %j',
    async ({ harness, isLimited, effect }) => {
        for (const [asks, expected] of [
            [true, 'ask'],
            [false, 'allow'],
        ] as const) {
            const { shell, called } = await start(
                { PreToolUse: [TOOL] },
                { effect, asks, isLimited, ...(harness ? { harness } : {}) },
            );
            await shell();
            expect(called).toEqual([{ effect: expected }]);
            await stop();
        }
    },
);

it('takes the first refusal, whatever else hooks say', async () => {
    const { shell } = await start({
        PreToolUse: [
            rewrites('pwd', 0.2),
            { command: `sleep 0.2; ${denies('one').command}` },
            denies('two'),
        ],
    });
    await expect(shell()).rejects.toThrow(/hook: one$/);
});

it('takes the input of the hook that ends last', async () => {
    const { shell } = await start({
        PreToolUse: [rewrites('slow', 1.5), rewrites('fast')],
    });
    // One after the other, `fast` would be the last.
    expect(await shell()).toEqual({ command: 'slow' });
});

it('ends a hook after its time', async () => {
    const { shell } = await start({
        PreToolUse: [{ command: 'sleep 5', timeout: 1, ...STRICT }],
    });
    await expect(shell()).rejects.toThrow(BLOCKED);
    expect(warnings.join()).toContain('hook timed out after 1s');
});

it.each([
    ['command', refuses('no')],
    [
        'mcp_tool',
        { ...TOOL, input: { answer: '{"decision":"block","reason":"no"}' } },
    ],
])(
    'does not take the time to check the files from a %s hook',
    async (_type, hook) => {
        const { shell } = await start(
            { PreToolUse: [{ ...hook, timeout: 3 }] },
            { effect: 'allow' },
        );
        hashing.ms = 3200;
        await expect(shell()).rejects.toThrow(/hook: no$/);
    },
);

it('checks the files once for hooks that start together', async () => {
    const hooks = Array.from({ length: 8 }, () => ({ command: 'exit 0' }));
    const { shell } = await start({ PreToolUse: hooks });
    hashing.count = 0;
    await shell();
    expect(hashing.count).toBe(1);
    // Never one from before.
    await shell();
    expect(hashing.count).toBe(2);
});

it('refuses a prompt for the start of a session once, as Codex CLI does', async () => {
    const { prompt } = await start({
        SessionStart: [
            { command: `echo '{"continue":false,"stopReason":"not now"}'` },
        ],
    });
    await expect(prompt()).rejects.toThrow('refused the prompt: not now');
    await prompt();
});

it('refuses each prompt that a hook stops', async () => {
    const { prompt } = await start({
        UserPromptSubmit: [refuses('no')],
    });
    await expect(prompt()).rejects.toThrow('refused the prompt: no');
    await expect(prompt()).rejects.toThrow('refused the prompt: no');
});
