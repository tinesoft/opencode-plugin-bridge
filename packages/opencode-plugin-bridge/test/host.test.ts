import { readFileSync, rmSync } from 'node:fs';
import type { Plugin } from '@opencode/plugin';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import plugin from '../src/index.ts';
import type { Rule } from '../src/types.ts';
import { FakeHome } from './fake-home.ts';

// What depends on the moment something happens. The rest of the host is tested in `e2e/`.

type Hook = (event: Record<string, unknown>) => Promise<void>;
type Info = { permissions: Rule[] };
const never = new Promise<never>(() => undefined);

async function* silence() {
    yield await never;
}

/** As much of opencode as the bridge's agents need. */
class Host {
    skillReload: () => Promise<void> = () => Promise.resolve();
    servers: string[] = [];
    /** The user's own MCP servers. */
    configured: string[] = [];
    readonly agents = new Map<string, Info>();
    /** Ends the wait of the bridge for the next event. */
    emit: (failure?: Error) => void = () => undefined;
    mcpReload = () => Promise.resolve();
    agentReload = () => this.loadAgents();
    private readonly hooks: Hook[] = [];
    private readonly permissionHooks: Hook[] = [];
    private readonly agentTransforms: ((editor: object) => void)[] = [];
    private readonly none = {
        transform: () => Promise.resolve(),
        reload: () => Promise.resolve(),
    };
    subscriptions = 0;

    constructor(private readonly project: string) {}

    private readonly loadAgents = () => {
        this.agents.clear();
        for (const run of this.agentTransforms)
            run({
                get: (id: string) => this.agents.get(id),
                update: (id: string, change: (info: Info) => void) => {
                    const info = { permissions: [] };
                    change(info);
                    this.agents.set(id, info);
                },
            });
        return Promise.resolve();
    };

    private async *events() {
        this.subscriptions++;
        for (;;) {
            const failure = await new Promise<Error | undefined>(
                (resolve) => (this.emit = resolve),
            );
            if (failure) throw failure;
            yield { type: 'mcp.status.changed' };
        }
    }

    readonly start = async () => {
        const context = {
            options: {},
            location: {
                directory: this.project,
                project: { directory: this.project },
            },
            skill: { ...this.none, reload: () => this.skillReload() },
            command: this.none,
            model: this.none,
            mcp: {
                transform: (run: (editor: object) => void) => {
                    run({
                        list: () => this.configured.map((name) => [name, {}]),
                        set: () => undefined,
                    });
                    return Promise.resolve();
                },
                reload: () => this.mcpReload(),
                list: () =>
                    Promise.resolve({
                        data: this.servers.map((name) => ({ name })),
                    }),
            },
            agent: {
                transform: (run: (editor: object) => void) => {
                    this.agentTransforms.push(run);
                    return this.loadAgents();
                },
                reload: () => this.agentReload(),
            },
            permission: {
                hook: (_name: string, hook: Hook) => {
                    this.permissionHooks.push(hook);
                    return Promise.resolve();
                },
            },
            tool: {
                hook: (_name: string, hook: Hook) => {
                    this.hooks.push(hook);
                    return Promise.resolve();
                },
                transform: () => Promise.resolve(),
                list: () => Promise.resolve([]),
            },
            session: {
                hook: () => Promise.resolve(),
                get: () => Promise.resolve({ agent: 'build' }),
            },
            event: {
                subscribe: ({ types }: { types: readonly string[] }) =>
                    types.includes('mcp.status.changed')
                        ? this.events()
                        : silence(),
            },
        };
        return plugin.setup(context as unknown as Plugin.Context);
    };

    /** What becomes of a permission that opencode's rules decided. */
    async decide(action: string, effect = 'allow'): Promise<string> {
        const event = { action, effect, resources: ['*'], sessionID: 's' };
        for (const hook of this.permissionHooks) await hook(event);
        return event.effect;
    }

    /** Whether the bridge refuses the call. */
    async refuses(agent: string, tool: string): Promise<boolean> {
        try {
            for (const hook of this.hooks) await hook({ agent, tool });
            return false;
        } catch {
            return true;
        }
    }
}

let home: FakeHome;
let host: Host;
let stop: (() => unknown) | undefined;
const agent = (id: string, limits: string) =>
    home.write(
        `${id.replace(':', '/agents/')}.md`,
        `---\ndescription: d\n${limits}\n---\nBody\n`,
    );
const enable = (...names: string[]) =>
    home.claude(
        Object.fromEntries(
            names.map((name) => [
                `${name}@m`,
                [{ scope: 'user', installPath: home.at(name) }],
            ]),
        ),
    );
const start = async () => {
    const cleanup = await host.start();
    stop = typeof cleanup === 'function' ? cleanup : undefined;
};
beforeEach(() => {
    home = new FakeHome();
    host = new Host(home.project);
    vi.stubEnv('HOME', home.at('home'));
    vi.stubEnv('USERPROFILE', home.at('home'));
    for (const name of ['CLAUDE_CONFIG_DIR', 'COPILOT_HOME', 'CODEX_HOME'])
        vi.stubEnv(name, undefined);
    vi.stubEnv('CLAUDE_CODE_PLUGIN_CACHE_DIR', undefined);
    vi.stubEnv('OPENCODE_PLUGIN_BRIDGE_MANAGED_DIR', home.at('managed'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    agent('p:x', 'disallowedTools: "mcp__*"');
    agent('p:free', 'model: opus');
    enable('p');
});
afterEach(() => {
    stop?.();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    home.remove();
});

it('holds a new plugin to its limits, and adds its agents, before the servers have loaded', async () => {
    await start();
    host.mcpReload = () => never;
    home.write('q/.mcp.json', { mcpServers: { srv: { command: 'node' } } });
    agent('q:y', 'disallowedTools: "mcp__*"');
    agent('p:free', 'disallowedTools: Bash');
    enable('p', 'q');
    await vi.waitFor(() => expect(host.agents.has('q:y')).toBe(true), 5000);
    host.servers = ['q:srv'];
    for (const id of ['p:x', 'q:y'])
        expect(await host.refuses(id, 'q_srv_hello'), id).toBe(true);
    expect(await host.refuses('p:free', 'q_srv_hello')).toBe(false);
    // An update can tighten an agent.
    expect(await host.refuses('p:free', 'shell')).toBe(true);

    // The server goes on until opencode has reloaded.
    enable('p');
    await vi.waitFor(() => expect(host.agents.has('q:y')).toBe(false), 5000);
    for (const id of ['p:x', 'q:y'])
        expect(await host.refuses(id, 'q_srv_hello'), id).toBe(true);
}, 15_000);

it('needs no reload of opencode to hold a new plugin to its limits', async () => {
    await start();
    host.agentReload = () => never;
    host.mcpReload = () => never;
    agent('q:y', 'disallowedTools: Bash');
    enable('p', 'q');
    await vi.waitFor(
        async () => expect(await host.refuses('q:y', 'shell')).toBe(true),
        5000,
    );
}, 10_000);

it('knows a server before opencode has told of it', async () => {
    await start();
    expect(await host.refuses('p:x', 'late_hello')).toBe(false);
    host.servers = ['late'];
    expect(await host.refuses('p:x', 'late_hello')).toBe(true);
});

it('goes on following the servers after an error', async () => {
    agent('p:x', 'tools: mcp__late, mcp__later');
    await start();
    const may = (action: string) =>
        host.agents
            .get('p:x')
            ?.permissions.some(
                (rule) => rule.action === action && rule.effect === 'allow',
            );
    await vi.waitFor(() => expect(host.subscriptions).toBe(1));
    host.emit(new Error('the stream broke'));
    await vi.waitFor(() => expect(host.subscriptions).toBe(2), 5000);
    host.servers = ['late'];
    host.emit();
    await vi.waitFor(() => expect(may('late_*')).toBe(true));
    expect(may('later_*')).toBe(false);
}, 10_000);

it.each([
    ['uninstalled', () => enable('p')],
    [
        'updated to one without the agent',
        () => rmSync(home.at('q/agents/y.md')),
    ],
])(
    'keeps the limits of a plugin that is %s, for later servers too',
    async (_how, change) => {
        agent('q:y', 'disallowedTools: "mcp__*"');
        enable('p', 'q');
        await start();
        change();
        // Something the bridge watches.
        home.write('managed/managed-settings.json', { x: 1 });
        await vi.waitFor(
            () => expect(host.agents.has('q:y')).toBe(false),
            5000,
        );
        host.servers = ['late'];
        expect(await host.refuses('q:y', 'late_hello')).toBe(true);
        expect(await host.refuses('p:free', 'late_hello')).toBe(false);
    },
    10_000,
);

it('adds new agents when the servers and agents both failed to reload once', async () => {
    await start();
    const { agentReload } = host;
    let failures = 0;
    host.mcpReload = () => Promise.reject(new Error('no'));
    host.agentReload = () =>
        failures++ ? agentReload() : Promise.reject(new Error('no'));
    agent('q:y', 'model: opus');
    enable('p', 'q');
    await vi.waitFor(() => expect(host.agents.has('q:y')).toBe(true), 5000);
}, 10_000);

it('notices a change although a hook has a field that is nested very deep', async () => {
    const deep = '['.repeat(200_000) + ']'.repeat(200_000);
    const hook = `{"type":"command","command":"true","x":${deep}}`;
    home.write(
        'h/hooks/hooks.json',
        `{"hooks":{"PreToolUse":[{"hooks":[${hook}]}]}}`,
    );
    enable('h');
    await start();
    const mcpReload = vi.fn(() => Promise.resolve());
    host.mcpReload = mcpReload;
    // What a comparison comes to after the hooks.
    home.write('h/.mcp.json', { mcpServers: { srv: { command: 'node' } } });
    enable('h');
    await vi.waitFor(() => expect(mcpReload).toHaveBeenCalled(), 5000);
}, 10_000);

describe('a tool that Codex CLI asks for before each call', () => {
    const config = (text: string) =>
        home.codex(`[plugins."c@m"]\n[plugins."c@m".mcp_servers.s]\n${text}`);
    const CONFIG = 'home/.codex/config.toml';
    const PROMPT = `default_tools_approval_mode = "prompt"
[plugins."c@m".mcp_servers.s.tools.free]
approval_mode = "approve"`;
    beforeEach(() => {
        const root = home.codexPlugin('c');
        home.write(`${root}/.mcp.json`, {
            s: { command: 'a' },
            s2: { command: 'a' },
        });
        config(PROMPT);
    });

    it('asks in opencode too, whatever its rules allow', async () => {
        await start();
        expect(await host.decide('c_s_any')).toBe('ask');
        expect(await host.decide('c_s_constructor')).toBe('ask');
        expect(await host.decide('c_s_any', 'deny')).toBe('deny');
        // These follow the rules of opencode.
        for (const action of ['c_s_free', 'c_s2_any', 'shell', 'c_s'])
            expect(await host.decide(action), action).toBe('allow');
        expect(await host.decide('c_s_free', 'ask')).toBe('ask');
    });

    it('follows the setting without a restart, and asks until the server is gone', async () => {
        await start();
        host.mcpReload = () => never;
        config('default_tools_approval_mode = "auto"');
        await vi.waitFor(
            async () => expect(await host.decide('c_s_any')).toBe('allow'),
            5000,
        );
        config(PROMPT);
        await vi.waitFor(
            async () => expect(await host.decide('c_s_any')).toBe('ask'),
            5000,
        );
        config('enabled = false');
        const other = home.codexPlugin('d');
        home.write(`${other}/.mcp.json`, { t: { command: 'a' } });
        home.codex(
            '[plugins."c@m"]\nenabled = false\n[plugins."d@m"]\n[plugins."d@m".mcp_servers.t]\ndefault_tools_approval_mode = "prompt"',
        );
        await vi.waitFor(
            async () => expect(await host.decide('d_t_any')).toBe('ask'),
            5000,
        );
        expect(await host.decide('c_s_any')).toBe('ask');
    }, 20_000);

    it('asks also when the plugin is turned off before the first call', async () => {
        await start();
        host.mcpReload = () => never;
        const other = home.codexPlugin('d');
        home.write(`${other}/.mcp.json`, { t: { command: 'a' } });
        home.write(
            `${other}/skills/x/SKILL.md`,
            '---\nname: x\ndescription: d\n---\n',
        );
        const reload = vi.fn(() => Promise.resolve());
        host.skillReload = reload;
        home.codex('[plugins."c@m"]\nenabled = false\n[plugins."d@m"]\n');
        await vi.waitFor(() => expect(reload).toHaveBeenCalled(), 5000);
        expect(await host.decide('c_s_any')).toBe('ask');
    }, 10_000);

    it('forgets a server that is gone, when another takes its names', async () => {
        await start();
        const other = home.codexPlugin('c_s');
        home.write(`${other}/.mcp.json`, { t: { command: 'a' } });
        const mcpReload = vi.fn(() => Promise.resolve());
        host.mcpReload = mcpReload;
        home.codex('[plugins."c@m"]\nenabled = false\n[plugins."c_s@m"]\n');
        await vi.waitFor(() => expect(mcpReload).toHaveBeenCalled(), 5000);
        await vi.waitFor(async () =>
            expect(await host.decide('c_s_t_any')).toBe('allow'),
        );
    }, 10_000);

    it("asks until opencode has reloaded, when another harness's copy takes the server over", async () => {
        const unblock: (() => void)[] = [];
        await start();
        host.mcpReload = () =>
            new Promise<void>((resolve) => unblock.push(resolve));
        const reloads = (count: number) =>
            vi.waitFor(() => expect(unblock).toHaveLength(count), 5000);
        // Something else changes first, and opencode takes long to reload for that.
        home.codexPlugin('d');
        home.codex(`${readFileSync(home.at(CONFIG), 'utf8')}\n[plugins."d@m"]`);
        await reloads(1);
        home.write('c/.claude-plugin/plugin.json', { name: 'c' }).write(
            'c/.mcp.json',
            { mcpServers: { s: { command: 'a' } } },
        );
        enable('p', 'c');
        await reloads(2);
        expect(await host.decide('c_s_any')).toBe('ask');
        unblock[0]?.();
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(await host.decide('c_s_any')).toBe('ask');
        unblock[1]?.();
        await vi.waitFor(async () =>
            expect(await host.decide('c_s_any')).toBe('allow'),
        );
    }, 15_000);

    it("leaves the user's own server of the name alone", async () => {
        host.configured = ['c:s'];
        await start();
        expect(await host.decide('c_s_any')).toBe('allow');
    });
});
