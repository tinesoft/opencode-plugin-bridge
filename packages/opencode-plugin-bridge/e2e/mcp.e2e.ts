import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { PACKAGE, Rig } from './rig.ts';

const rig = new Rig({ SET: 'set', EMPTY: '', A_SECRET: 's3cret' });
const started = path.join(rig.root, 'started');
mkdirSync(started);

const server = (name: string, ...args: string[]) => ({
    command: process.execPath,
    args: [path.join(PACKAGE, 'e2e/server.mjs'), started, name, ...args],
});
interface Start {
    pid: number;
    record: { args: string[]; cwd: string; env: object; FROM_OPTION?: string };
}
const file = (name: string, by: string) => `${started}/${name}.${by}.json`;
const start = async (name: string, by: string): Promise<Start> =>
    vi.waitFor(() => JSON.parse(readFileSync(file(name, by), 'utf8')), {
        timeout: 10_000,
    });

/** Records the header each harness and opencode send to a remote server, and refuses them. */
const requests = new Map<string, Map<string, string>>();
const remote = createServer((request, response) => {
    const url = request.url ?? '';
    const seen = requests.get(url) ?? new Map();
    seen.set(String(request.headers['x-by']), String(request.headers['x-key']));
    requests.set(url, seen);
    response.writeHead(404).end();
});

const sent = (url: string, by: string) =>
    vi.waitFor(
        () => {
            const key = requests.get(url)?.get(by);
            if (key === undefined) throw new Error(`${by} sent nothing`);
            return key;
        },
        { timeout: 10_000 },
    );

const VARIABLES = [
    '${CLAUDE_PLUGIN_ROOT}|${CLAUDE_PLUGIN_DATA}|${CLAUDE_PROJECT_DIR}',
    '${PLUGIN_ROOT}|${PLUGIN_DATA}|${COPILOT_PLUGIN_ROOT}',
    '${SET}|${SET:-d}|${EMPTY:-d}|${NO:-d}|${NO}|$SET|$NO',
    '${user_config.plain}|${user_config.preset}',
];
/** A deny pattern, and a URL that Claude Code blocks with it. */
const DENIED_URLS = [
    ['q', 'q?x=1'],
    ['s', 's/'],
    ['n/', 'n'],
    ['x/../d#f', 'd'],
] as const;
const schema = 'https://agent-plugins.org/schemas/1.0.0';
const plugins = {
    claude: {
        alpha: {
            '.claude-plugin/plugin.json': {
                userConfig: Object.fromEntries(
                    ['plain', 'preset', 'token', 'missing'].map((title) => [
                        title,
                        {
                            type: 'string',
                            title,
                            description: title,
                            ...(title === 'preset' ? { default: 'def' } : {}),
                            sensitive: ['token', 'missing'].includes(title),
                        },
                    ]),
                ),
                mcpServers: { both: server('alpha-manifest') },
            },
            '.mcp.json': {
                mcpServers: {
                    both: server('alpha-file'),
                    vars: { ...server('alpha-vars', ...VARIABLES), cwd: '/' },
                    secret: {
                        ...server('alpha-secret'),
                        env: { FROM_OPTION: '${user_config.token}' },
                    },
                    missing: server('missing', '${user_config.missing}'),
                    mine: server('alpha-mine'),
                    off: server('alpha-off'),
                    denied: server('alpha-denied'),
                },
            },
        },
        // Installed by the user, and turned off.
        unwanted: { '.mcp.json': { mcpServers: { a: server('unwanted') } } },
    },
    copilot: {
        beta: {
            'plugin.json': { mcpServers: { no: server('beta-manifest') } },
            '.mcp.json': {
                mcpServers: {
                    vars: {
                        ...server('beta-vars', ...VARIABLES),
                        env: { FROM_FILE: 'SET' },
                    },
                    off: server('beta-off'),
                },
            },
        },
        gamma: {
            'plugin.json': { $schema: `${schema}/plugin.schema.json` },
            'mcp.json': {
                $schema: `${schema}/mcp.schema.json`,
                mcpServers: {
                    standard: {
                        ...server('gamma-vars', ...VARIABLES),
                        // The standard allows no absolute path here.
                        command: 'node',
                        type: 'stdio',
                    },
                },
            },
        },
    },
};

beforeAll(async () => {
    await new Promise<void>((done) => remote.listen(0, '127.0.0.1', done));
    const { port } = remote.address() as AddressInfo;
    for (const [plugin, key] of [
        ['alpha', '${SET}|${NO:-d}|${user_config.plain}'],
        ['beta', '${SET}|$SET|${NO:-d}|${PLUGIN_ROOT}'],
    ] as const) {
        const servers =
            plugin === 'alpha'
                ? plugins.claude.alpha['.mcp.json'].mcpServers
                : plugins.copilot.beta['.mcp.json'].mcpServers;
        Object.assign(servers, {
            [`${plugin}-remote`]: {
                type: 'http',
                url: `http://127.0.0.1:${port}/${plugin}`,
                headers: { 'X-Key': key, 'X-By': '${STARTED_BY}' },
            },
        });
    }
    Object.assign(
        plugins.claude.alpha['.mcp.json'].mcpServers,
        {
            'other-port': {
                type: 'http',
                url: `http://m.x.localhost:${port}/a`,
            },
        },
        Object.fromEntries(
            DENIED_URLS.map(([, url], index) => [
                `url-${index}`,
                { type: 'http', url: `http://127.0.0.1:${port}/${url}` },
            ]),
        ),
    );

    await Promise.all(
        (['claude', 'copilot'] as const).map(async (cli) => {
            const market = `from-${cli}`;
            const names = Object.entries(plugins[cli]);
            rig.write(`${market}/.claude-plugin/marketplace.json`, {
                name: market,
                owner: { name: 'Test' },
                plugins: names.map(([name]) => ({
                    name,
                    source: `./${name}`,
                    description: 'A test plugin',
                })),
            });
            for (const [name, files] of names)
                for (const [target, content] of Object.entries<object>({
                    ...(cli === 'claude'
                        ? { '.claude-plugin/plugin.json': {} }
                        : {}),
                    ...files,
                }))
                    rig.write(
                        `${market}/${name}/${target}`,
                        target.endsWith('plugin.json')
                            ? {
                                  name,
                                  version: '1.0.0',
                                  description: 'A test plugin',
                                  ...content,
                              }
                            : content,
                    );
            await rig.cli(
                cli,
                'plugin',
                'marketplace',
                'add',
                `${rig.root}/${market}`,
            );
            for (const [name] of names)
                await rig.cli(
                    cli,
                    'plugin',
                    'install',
                    `${name}@${market}`,
                    ...(name === 'alpha' ? ['--config', 'plain=yes'] : []),
                );
        }),
    );
    await rig.cli('claude', 'plugin', 'disable', 'unwanted@from-claude');
    await rig.cli('copilot', 'mcp', 'disable', 'off');
    rig.write('project/.claude/settings.json', {
        enabledPlugins: { 'unwanted@from-claude': true },
        deniedMcpServers: [
            { serverName: 'plugin:alpha:denied' },
            // Every port of the hosts, too.
            { serverUrl: 'http://*.x.localhost' },
            ...DENIED_URLS.map(([pattern]) => ({
                serverUrl: `http://127.0.0.1:${port}/${pattern}`,
            })),
        ],
    });
    await rig.startOpencode(
        {
            package: PACKAGE,
            options: {
                userConfig: {
                    'alpha@from-claude': {
                        token: '{env:A_SECRET}',
                        missing: '{env:NOT_SET}',
                    },
                },
            },
        },
        {
            mcp: {
                servers: {
                    'alpha:mine': {
                        type: 'local',
                        command: [
                            process.execPath,
                            ...server('users-own').args,
                        ],
                    },
                    'alpha:off': {
                        type: 'local',
                        command: ['none'],
                        disabled: true,
                    },
                },
            },
        },
    );
    // opencode loads a project with the first request for it.
    await vi.waitFor(
        async () => expect(await status()).toHaveProperty('alpha:vars'),
        { timeout: 30_000 },
    );
});
afterAll(() => {
    rig.stop();
    remote.close();
});

const list = async () =>
    JSON.parse(await rig.bridge('list', '--json')).plugins as {
        name: string;
        mcpServers: { id: string }[];
        skippedServers: { id: string; reason: string }[];
    }[];
const status = async () =>
    Object.fromEntries(
        (
            await rig.api<{ name: string; status: { status: string } }[]>(
                'GET',
                '/api/mcp',
            )
        ).map(({ name, status }) => [name, status.status]),
    );

/** Whether a server's process is still there. */
const runs = (id: number) => {
    try {
        return process.kill(id, 0);
    } catch {
        return false;
    }
};

it('starts servers as Claude Code does', async () => {
    const { mcp_servers } = await rig.claudeInit(async () => {
        await start('alpha-vars', 'claude');
        await sent('/alpha', 'claude');
    });
    const claude = await start('alpha-vars', 'claude');
    expect((await start('alpha-vars', 'opencode')).record).toEqual(
        claude.record,
    );
    expect(claude.record.cwd).toBe(rig.project);
    await start('alpha-manifest', 'opencode');
    expect(existsSync(file('alpha-file', 'opencode'))).toBe(false);
    expect(existsSync(file('alpha-file', 'claude'))).toBe(false);
    const names = mcp_servers.map(({ name }) => name);
    const ours = Object.keys(await status());
    for (const name of [
        'denied',
        'url-0',
        'url-1',
        'url-2',
        'url-3',
        'other-port',
    ]) {
        expect(names).not.toContain(`plugin:alpha:${name}`);
        expect(ours).not.toContain(`alpha:${name}`);
    }
    for (const by of ['claude', 'opencode'])
        expect(await sent('/alpha', by)).toBe('set|d|yes');
});

it('starts servers as Copilot CLI does', async () => {
    rig.write('from-copilot/beta/commands/x.md', 'x');
    const names = ['beta-vars', 'gamma-vars'];
    await rig.copilotSlash('/beta:x', () =>
        Promise.all([
            ...names.map((name) => start(name, 'copilot')),
            sent('/beta', 'copilot'),
        ]),
    );
    for (const name of names) {
        const copilot = await start(name, 'copilot');
        expect((await start(name, 'opencode')).record).toEqual(copilot.record);
    }
    for (const by of ['copilot', 'opencode'])
        for (const name of ['beta-manifest', 'beta-off'])
            expect(existsSync(file(name, by))).toBe(false);
    for (const by of ['copilot', 'opencode'])
        expect(await sent('/beta', by)).toBe(
            `set|set|d|${rig.root}/from-copilot/beta`,
        );
});

it.each([
    ['alpha_vars', 'alpha-vars'],
    ['beta_vars', 'beta-vars'],
    ['gamma_standard', 'gamma-vars'],
])('lets the model call a tool of %s', async (namespace, name) => {
    await vi.waitFor(async () =>
        expect((await status())[namespace.replace('_', ':')]).toBe('connected'),
    );
    const text = await rig.send(
        'prompt',
        { text: `RUN return await tools.${namespace}.hello({})` },
        2,
    );
    expect(text).toContain(`hello from ${name}`);
});

it('gives a server the secret from the options, and prints it nowhere', async () => {
    const { record } = await start('alpha-secret', 'opencode');
    expect(record.FROM_OPTION).toBe('s3cret');
    const output = (await rig.bridge('list')) + JSON.stringify(await list());
    expect(output).not.toContain('s3cret');
    expect(output).not.toContain('A_SECRET');
    const [alpha] = await list();
    expect(alpha?.mcpServers).toContainEqual({ id: 'alpha:secret' });
    expect(alpha?.skippedServers).toContainEqual({
        id: 'alpha:missing',
        reason: expect.stringContaining('the sensitive value "missing"'),
    });
});

it("keeps the user's own servers, and lets them turn one off", async () => {
    await start('users-own', 'opencode');
    expect(existsSync(file('alpha-mine', 'opencode'))).toBe(false);
    expect(await status()).toMatchObject({ 'alpha:off': 'disabled' });
    const [alpha] = await list();
    for (const id of ['alpha:mine', 'alpha:off'])
        expect(alpha?.skippedServers).toContainEqual({
            id,
            reason: 'you configured a server of this name in opencode',
        });
});

it('lets a repository deny a server, and never start one', async () => {
    const names = Object.keys(await status());
    expect(names).not.toContain('alpha:denied');
    expect(names).not.toContain('unwanted:a');
    expect(existsSync(file('unwanted', 'opencode'))).toBe(false);
    expect(existsSync(file('missing', 'opencode'))).toBe(false);
});

it('starts nothing for an installed plugin the settings do not mention, as in Claude Code', async () => {
    const settings = `${rig.root}/home/.claude/settings.json`;
    const before = readFileSync(settings, 'utf8');
    const { pid } = await start('alpha-secret', 'opencode');
    const alphas = async () =>
        Object.keys(await status()).filter((name) => /^alpha:v/.test(name));
    try {
        for (const content of [
            JSON.stringify({ ...JSON.parse(before), enabledPlugins: {} }),
            before.slice(0, -10),
        ]) {
            writeFileSync(settings, content);
            const { mcp_servers } = await rig.claudeInit();
            expect(
                mcp_servers.filter(({ name }) => name.includes(':alpha:')),
            ).toEqual([]);
            expect(await rig.bridge('list')).not.toContain('+ alpha');
            await vi.waitFor(async () => expect(await alphas()).toEqual([]), {
                timeout: 10_000,
                interval: 200,
            });
        }
        await vi.waitFor(() => expect(runs(pid)).toBe(false), {
            timeout: 10_000,
        });
    } finally {
        writeFileSync(settings, before);
    }
    await vi.waitFor(
        async () => expect(await alphas()).toEqual(['alpha:vars']),
        {
            timeout: 10_000,
            interval: 200,
        },
    );
});

it("stops a plugin's servers when it is disabled, without a restart", async () => {
    const { pid } = await start('beta-vars', 'opencode');
    expect(runs(pid)).toBe(true);
    // The test before this one restarts it, and the record of the stopped one stays until then.
    const other = await vi.waitFor(async () => {
        const found = await start('alpha-vars', 'opencode');
        expect(runs(found.pid)).toBe(true);
        return found;
    }, 10_000);
    await rig.cli('copilot', 'plugin', 'disable', 'beta@from-copilot');
    await vi.waitFor(() => expect(runs(pid)).toBe(false), {
        timeout: 20_000,
        interval: 200,
    });
    expect(await status()).not.toHaveProperty('beta:vars');
    // The servers of other plugins go on.
    expect(runs(other.pid)).toBe(true);
    expect((await start('alpha-vars', 'opencode')).pid).toBe(other.pid);
});
