import {
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PACKAGE, Rig } from './rig.ts';

const rig = new Rig({
    SECRET: 's3cret-value',
    LEAK: 'leaked',
    LANG: 'C.UTF-8',
    LC_ALL: 'C',
    LC_CTYPE: 'C',
    LOGNAME: 'me',
    USER: 'me',
    SHELL: '/bin/sh',
    TERM: 'dumb',
    TZ: 'UTC',
    TMPDIR: '/tmp',
    TMP: '/tmp',
    EDITOR: 'none',
    NODE_EXTRA_CA_CERTS: '/none.pem',
    PIP_CERT: '',
    NODE_REPL_AUTH_TOKEN: 'none',
});
const CONFIG = `${rig.root}/home/.codex/config.toml`;
const started = path.join(rig.root, 'started');
mkdirSync(started);

const script = path.join(PACKAGE, 'e2e/codex-server.mjs');
const args = (name: string, ...more: string[]) => [
    script,
    started,
    name,
    ...more,
];
const server = (name: string, more: object = {}, ...rest: string[]) => ({
    command: 'node',
    args: args(name, ...rest),
    ...more,
});
const VARIABLES = ['${SECRET}', '$SECRET', '${SECRET:-d}', '$1'];

interface Start {
    name: string;
    pid: number;
    record: { args: string[]; cwd: string; env: Record<string, string> };
}
const allStarts = () =>
    readdirSync(started).map(
        (file) =>
            JSON.parse(readFileSync(path.join(started, file), 'utf8')) as Start,
    );
const starts = () =>
    Object.fromEntries(allStarts().map((start) => [start.name, start]));
const LATE = 'late\\nsecret';
/** Its presence sets variables in opencode. */
const again = path.join(rig.root, 'again');
const forget = () => {
    for (const file of readdirSync(started)) rmSync(path.join(started, file));
};

/** The headers with which each remote server was called, by its path. */
const calls = new Map<string, Record<string, unknown>>();
const remote = createServer((request, response) => {
    if (request.method === 'POST')
        calls.set(request.url ?? '', {
            authorization: request.headers.authorization,
            ...Object.fromEntries(
                Object.entries(request.headers).filter(([name]) =>
                    name.startsWith('x-test'),
                ),
            ),
        });
    response.writeHead(404).end();
});

const schema = 'https://agent-plugins.org/schemas/1.0.0';
const plugins = (port: number): Record<string, Record<string, object>> => {
    const url = (name: string) => `http://127.0.0.1:${port}/${name}`;
    return {
        own: {
            '.codex-plugin/plugin.json': {},
            '.mcp.json': {
                mcpServers: {
                    plain: server(
                        'plain',
                        {
                            env: { MINE: '${SECRET}', TZ: 'Asia/Tokyo' },
                            env_vars: [
                                'SECRET',
                                { name: 'NOT_SET' },
                                'NODE_REPL_AUTH_TOKEN',
                            ],
                        },
                        ...VARIABLES,
                    ),
                    bare: { ...server('bare'), type: 'stdio' },
                    folder: server('folder', { cwd: 'sub' }),
                    above: server('above', { cwd: '../..' }),
                    text: server('text', {}, '${CLAUDE_PLUGIN_ROOT}/x'),
                    missing: { command: 'no-such-program' },
                    off: server('off'),
                    shipped: server('shipped', { enabled: false }),
                    loose: { command: './run.sh' },
                    wrong: { ...server('wrong'), url: 'https://a.test' },
                    'a name': server('named'),
                    given: {
                        url: url('given'),
                        http_headers: { 'X-Test-A': '${SECRET}' },
                        env_http_headers: {
                            'X-Test-B': 'SECRET',
                            'X-Test-C': 'NOT_SET',
                        },
                        bearer_token_env_var: 'SECRET',
                    },
                    ignored: {
                        type: 'http',
                        url: url('ignored'),
                        headers: { 'X-Test-A': 'HEADER-MARK' },
                    },
                    tokenless: {
                        url: url('tokenless'),
                        bearer_token_env_var: 'NOT_SET',
                    },
                },
            },
            'sub/x': {},
        },
        // Made for Claude Code. Its manifest beats its file.
        theirs: {
            '.claude-plugin/plugin.json': { mcpServers: './more.json' },
            '.mcp.json': { file: server('file') },
            'more.json': { more: server('more') },
        },
        std: {
            'plugin.json': { $schema: `${schema}/plugin.schema.json` },
            'mcp.json': {
                $schema: `${schema}/mcp.schema.json`,
                mcpServers: {
                    standard: server(
                        'standard',
                        {
                            type: 'stdio',
                            env: {
                                MINE: '${PLUGIN_DATA}/x',
                                SECRET: '${SECRET}',
                            },
                        },
                        '${PLUGIN_ROOT}|${PLUGIN_DATA}',
                        ...VARIABLES,
                    ),
                    data: server('data', {
                        type: 'stdio',
                        cwd: '${PLUGIN_DATA}',
                    }),
                    claude: server(
                        'claude',
                        { type: 'stdio' },
                        '${CLAUDE_PLUGIN_ROOT}',
                    ),
                    unknown: server('unknown', {
                        type: 'stdio',
                        enabled: true,
                    }),
                    far: {
                        type: 'streamable-http',
                        url: url('far'),
                        headers: {
                            Authorization: 'x',
                            'X-Test-A': '${SECRET}',
                        },
                    },
                },
            },
            '.codex-plugin/plugin.json': {
                mcpServers: {
                    standard: { command: 'ignored', env_vars: ['SECRET'] },
                },
            },
        },
        // Both have a server of one name.
        twice: {
            '.codex-plugin/plugin.json': {},
            '.mcp.json': { both: server('both-twice') },
        },
        again: {
            '.codex-plugin/plugin.json': {},
            '.mcp.json': { both: server('both-again') },
        },
    };
};

const setting = (name: string, text: string, plugin = 'own') =>
    `[plugins."${plugin}@m".mcp_servers.${name}]\n${text}\n`;
const USER = `${setting('off', 'enabled = false')}${setting('shipped', 'enabled = true')}`;

/** Runs with other settings of the user's for servers. */
const withConfig = async <Value>(
    text: string,
    check: () => Promise<Value>,
): Promise<Value> => {
    const before = readFileSync(CONFIG, 'utf8');
    writeFileSync(CONFIG, `${before}\n${text}\n`);
    try {
        return await check();
    } finally {
        writeFileSync(CONFIG, before);
    }
};

/** The local servers that Codex CLI starts, and the tools it offers its model of each. */
const theirs = async () => {
    const [request] = await rig.codexPrompt('hi');
    return Object.fromEntries(
        (request?.tools ?? [])
            .filter(({ name }) => name?.startsWith('mcp__'))
            .map(({ name = '', tools = [] }) => [
                name.slice('mcp__'.length),
                tools.map((tool) => tool.name),
            ]),
    );
};
interface Listed {
    name: string;
    mcpServers: { id: string }[];
    skippedServers: { id: string; reason: string }[];
    issues: string[];
}
const listed = async () =>
    (JSON.parse(await rig.bridge('list', '--json')) as { plugins: Listed[] })
        .plugins;
const ours = async () =>
    (await listed()).flatMap(({ mcpServers }) =>
        mcpServers.map(({ id }) => id),
    );
const reasons = async () =>
    Object.fromEntries(
        (await listed()).flatMap(({ skippedServers }) =>
            skippedServers.map(({ id, reason }) => [id, reason]),
        ),
    );
const status = async () =>
    Object.fromEntries(
        (
            await rig.api<{ name: string; status: { status: string } }[]>(
                'GET',
                '/api/mcp',
            )
        ).map(({ name, status }) => [name, status.status]),
    );
const runs = (id: number) => {
    try {
        return process.kill(id, 0);
    } catch {
        return false;
    }
};
const eventually = (check: () => unknown) =>
    vi.waitFor(async () => void (await check()), {
        timeout: 20_000,
        interval: 200,
    });

/** What Codex CLI did, before opencode started. */
let codexStarts: Record<string, Start>;
let codexTools: Record<string, string[]>;
let codexCalls: Map<string, Record<string, unknown>>;

beforeAll(async () => {
    await new Promise<void>((done) => remote.listen(0, '127.0.0.1', done));
    const all = plugins((remote.address() as AddressInfo).port);
    for (const [name, files] of Object.entries(all))
        for (const [file, content] of Object.entries(files))
            rig.write(
                `market/${name}/${file}`,
                file.endsWith('plugin.json')
                    ? {
                          name,
                          version: '1.0.0',
                          description: 'A test plugin',
                          ...content,
                      }
                    : content,
            );
    rig.write('market/.agents/plugins/marketplace.json', {
        name: 'm',
        plugins: Object.keys(all).map((name) => ({
            name,
            source: { source: 'local', path: `./${name}` },
        })),
    });
    await rig.cli(
        'codex',
        'plugin',
        'marketplace',
        'add',
        `${rig.root}/market`,
    );
    for (const name of Object.keys(all))
        await rig.cli('codex', 'plugin', 'add', `${name}@m`);
    writeFileSync(CONFIG, `${readFileSync(CONFIG, 'utf8')}\n${USER}`);
    await rig.startModel();
    codexTools = await theirs();
    codexStarts = starts();
    codexCalls = new Map(calls);
    forget();
    calls.clear();
    rig.write('late/package.json', {
        name: 'late',
        type: 'module',
        exports: './index.js',
    });
    // Another plugin of opencode, which sets variables after the bridge has looked at them.
    rig.write(
        'late/index.js',
        `import { existsSync, writeFileSync } from 'node:fs';
        const set = (when) => {
            process.env['LATE_' + when] = process.env['LATE.' + when] = '${LATE}';
        };
        export default {
            id: 'late',
            setup: async () => {
                await new Promise((done) => setTimeout(done, 1000));
                set('FIRST');
                const timer = setInterval(() => {
                    if (!existsSync('${again}')) return;
                    set('AGAIN');
                    writeFileSync('${again}.done', '');
                    clearInterval(timer);
                }, 50);
            },
        };`,
    );
    await rig.startOpencode(PACKAGE, {
        plugins: [PACKAGE, `${rig.root}/late`],
    });
    await eventually(async () => {
        const found = await status();
        expect(found['own:plain']).toBe('connected');
        expect(found['std:data']).toBe('connected');
        expect(Object.values(found)).not.toContain('pending');
    });
});
afterAll(() => {
    rig.stop();
    remote.close();
});

it('starts the servers that Codex CLI starts, but for those with a path variable as text', async () => {
    const names = Object.keys(codexStarts).sort();
    expect(names).toEqual([
        'above',
        'bare',
        'both-again',
        'claude',
        'data',
        'folder',
        'more',
        'plain',
        'shipped',
        'standard',
        'text',
    ]);
    expect(Object.keys(starts()).sort()).toEqual(
        names.filter((name) => !['claude', 'text'].includes(name)),
    );
    // The text reaches the server there.
    expect(codexStarts.text?.record.args).toEqual(['${CLAUDE_PLUGIN_ROOT}/x']);
    expect(codexStarts.claude?.record.args).toEqual(['${CLAUDE_PLUGIN_ROOT}']);
});

/**
 * Codex CLI puts folders of its own programs in front of the PATH: one of its package, and one in its home, which it
 * doesn't make when that is in Linux's folder for temporary files. Nothing else may differ.
 */
function expectAsInCodex({ name, record }: Start): void {
    const codex = codexStarts[name]?.record;
    const folders = codex?.env.PATH?.split(':') ?? [];
    const others = folders.findIndex(
        (folder) =>
            !/\/codex-path$|\/\.codex\/tmp\/arg0[^/]*\/[^/]+$/.test(folder),
    );
    expect(others, folders.join(':')).toBeGreaterThan(0);
    const own = folders.slice(0, others);
    expect(
        {
            ...record,
            env: { ...record.env, PATH: [...own, record.env.PATH].join(':') },
        },
        name,
    ).toEqual(codex);
}

it('gives each its folder, arguments and environment, and nothing else', () => {
    for (const start of Object.values(starts())) expectAsInCodex(start);
    const { plain, bare, standard, data } = codexStarts;
    expect(bare?.record.cwd).toBe(rig.project);
    expect(plain?.record.env).toMatchObject({
        SECRET: 's3cret-value',
        MINE: '${SECRET}',
        TZ: 'Asia/Tokyo',
    });
    expect(bare?.record.env).not.toHaveProperty('SECRET');
    expect(plain?.record.env).not.toHaveProperty('NODE_REPL_AUTH_TOKEN');
    expect(standard?.record.cwd).toMatch(/plugins\/cache\/m\/std\/1\.0\.0$/);
    expect(standard?.record.env.SECRET).toBe('s3cret-value');
    expect(data?.record.cwd).toMatch(
        /plugins\/data\/agent-plugins\/[0-9a-f]{64}$/,
    );
});

it('tells of a program that is not there', async () => {
    const servers = await rig.api<
        { name: string; status: { error?: string } }[]
    >('GET', '/api/mcp');
    expect(
        servers.find(({ name }) => name === 'own:missing')?.status.error,
    ).toMatch(/no-such-program.*No such file/);
});

/** The processes of a server. Those that Codex CLI started have ended with it. */
const living = (name: string) =>
    allStarts()
        .filter((start) => start.name === name && runs(start.pid))
        .map(({ pid }) => pid);

// Before the tests that change a config: after a change, the bridge looks at the variables again.
it('withholds a variable that is set before a server starts again', async () => {
    writeFileSync(again, '');
    await eventually(() => expect(existsSync(`${again}.done`)).toBe(true));
    const [first = 0, ...others] = living('bare');
    expect(others).toEqual([]);
    process.kill(first);
    await eventually(() => expect(runs(first)).toBe(false));
    await eventually(async () => {
        await rig.send(
            'prompt',
            { text: 'RUN return await tools.own_bare.hello({})' },
            2,
        );
        expect(living('bare')).toHaveLength(1);
    });
    const [pid] = living('bare');
    const start = allStarts().find((item) => item.pid === pid);
    if (!start) throw new Error('not started');
    expectAsInCodex(start);
});

it('calls remote servers with the headers that Codex CLI sends', async () => {
    await eventually(() => expect(calls.size).toBe(codexCalls.size));
    expect(Object.fromEntries(calls)).toEqual(Object.fromEntries(codexCalls));
    expect(Object.fromEntries(codexCalls)).toEqual({
        '/given': {
            authorization: 'Bearer s3cret-value',
            'x-test-a': '${SECRET}',
            'x-test-b': 's3cret-value',
        },
        '/ignored': { authorization: undefined },
        '/far': { authorization: undefined, 'x-test-a': '${SECRET}' },
    });
});

it('says why a server is missing, and shows no value of one', async () => {
    expect(await reasons()).toEqual({
        'own:text': expect.stringContaining('"${CLAUDE_PLUGIN_ROOT}"'),
        'own:off': 'disabled in Codex CLI',
        'own:loose': expect.stringContaining('looked for in the project'),
        'own:wrong': 'its definition is not valid',
        'own:a name': expect.stringContaining('name'),
        'own:tokenless': expect.stringContaining('"NOT_SET"'),
        'std:claude': expect.stringContaining('"${CLAUDE_PLUGIN_ROOT}"'),
        'std:unknown': 'its definition is not valid',
        'twice:both': 'Codex CLI has the server of this name from again@m',
    });
    const text = await rig.bridge('list');
    expect(text).toContain('own:ignored goes without its "headers"');
    expect(text).not.toContain('not carried over');
    const output = text + (await rig.bridge('list', '--json')) + rig.log;
    for (const secret of ['s3cret-value', 'HEADER-MARK'])
        expect(output).not.toContain(secret);
});

it.each([
    ['own_plain', 'plain'],
    ['std_standard', 'standard'],
])('lets the model call a tool of %s', async (namespace, name) => {
    const text = await rig.send(
        'prompt',
        { text: `RUN return await tools.${namespace}.hello({})` },
        2,
    );
    expect(text).toContain(`hello from ${name}`);
});

it.each([
    ['enabled = false', undefined],
    ['enabled_tools = ["read"]', ['read']],
    ['enabled_tools = []', undefined],
    ['disabled_tools = ["read"]', ['hello']],
    ['disabled_tools = []', ['hello', 'read']],
])(
    'skips a server that is off, or limited to some of its tools: %s',
    async (text, tools) => {
        await withConfig(setting('plain', text), async () => {
            const found = await theirs();
            expect(found.plain).toEqual(tools);
            expect(found.bare).toEqual(codexTools.bare);
            const isWhole = tools?.length === codexTools.plain?.length;
            expect((await ours()).includes('own:plain')).toBe(isWhole);
        });
    },
);

it.each([
    ['one of the user', '[mcp_servers.plain]\ncommand = "none"', 'own:plain'],
    [
        'that of another plugin, also when it is off',
        setting('both', 'enabled = false', 'again'),
        'twice:both',
    ],
])(
    'leaves out a server whose place another takes: %s',
    async (_what, text, id) => {
        await withConfig(text, async () => {
            expect(await theirs()).not.toHaveProperty(id.split(':')[1] ?? '');
            expect(await ours()).not.toContain(id);
        });
    },
);

it.each([
    'enabled = "SECRET-MARK"',
    'enabled_tools = "SECRET-MARK"',
    'default_tools_approval_mode = "SECRET-MARK"',
    'tools = { hello = { approval_mode = "SECRET-MARK" } }',
])('loads nothing where Codex CLI refuses its config: %s', async (text) => {
    await withConfig(setting('plain', text), async () => {
        await expect(rig.codexSkills()).rejects.toThrow();
        const output = await rig.bridge('list');
        expect(output).toContain('not a valid config');
        expect(output).not.toContain('SECRET-MARK');
    });
});

describe("a repository's config", () => {
    const file = `${rig.project}/.codex/config.toml`;
    const trust = `[projects."${rig.project}"]\ntrust_level = "trusted"`;
    const repo = (text: string) =>
        rig.write('project/.codex/config.toml', text);

    it('takes a server away, and starts none, whatever Codex CLI does in a trusted project', async () => {
        try {
            await withConfig(trust, async () => {
                repo(
                    setting('bare', 'enabled = false') +
                        setting('off', 'enabled = true'),
                );
                const found = await theirs();
                expect(found).not.toHaveProperty('bare');
                // Here the bridge is stricter: ADR 0002.
                expect(found).toHaveProperty('off');
                const all = await ours();
                expect(all).not.toContain('own:bare');
                expect(all).not.toContain('own:off');
            });
        } finally {
            rmSync(file);
        }
    });

    it('starts no server of a plugin that the user turned off', async () => {
        const before = readFileSync(CONFIG, 'utf8');
        const on = '[plugins."theirs@m"]\nenabled = ';
        expect(before).toContain(`${on}true`);
        writeFileSync(
            CONFIG,
            `${before.replace(`${on}true`, `${on}false`)}\n${trust}\n`,
        );
        try {
            repo(`${on}true\n${setting('more', 'enabled = true', 'theirs')}`);
            expect(await theirs()).toHaveProperty('more');
            expect(await ours()).not.toContain('theirs:more');
            await eventually(async () =>
                expect(await status()).not.toHaveProperty('theirs:more'),
            );
        } finally {
            writeFileSync(CONFIG, before);
            rmSync(file);
        }
    });
});

it('asks before each call of a tool for which Codex CLI would, also after "always"', async () => {
    const mode = setting('plain', 'default_tools_approval_mode = "prompt"');
    const callThere = async (tool: string) => {
        rig.model.script = ({ messages }) =>
            messages.at(-1)?.role === 'tool'
                ? 'done'
                : [{ tool, input: {}, namespace: 'mcp__plain' }];
        try {
            const requests = await rig.codexPrompt('hi', '-s', 'read-only');
            return JSON.stringify(requests.at(-1)?.messages.at(-1));
        } finally {
            rig.model.script = undefined;
        }
    };
    // Without a session to ask in, Codex CLI refuses what it would ask for.
    expect(await callThere('read')).toContain('read from plain');
    await withConfig(mode, async () => {
        expect(await callThere('read')).toContain('approval is unavailable');
        const { id } = await rig.api<{ id: string }>('POST', '/api/session', {
            location: { directory: rig.project },
        });
        const pending = () =>
            rig.api<{ id: string; action: string }[]>(
                'GET',
                `/api/session/${id}/permission`,
            );
        // A prompt can come in while the last answer is on its way, so all of a request count.
        const answers = () =>
            Math.max(
                ...rig.model.requests
                    .filter(({ input }) => !input)
                    .map(
                        ({ messages }) =>
                            messages.filter(
                                (message) =>
                                    message.role === 'tool' &&
                                    JSON.stringify(message).includes(
                                        'read from plain',
                                    ),
                            ).length,
                    ),
            );
        const call = () =>
            rig.api('POST', `/api/session/${id}/prompt`, {
                text: 'RUN return await tools.own_plain.read({})',
            });
        // Until opencode has the setting, the call runs without a question.
        await eventually(async () => {
            const before = answers();
            await call();
            await vi.waitFor(async () => {
                if (answers() === before)
                    expect(await pending()).toHaveLength(1);
            }, 5000);
            expect(await pending()).toHaveLength(1);
        });
        const reply = async (decision: string) => {
            const before = answers();
            const [request] = await pending();
            expect(request?.action).toBe('own_plain_read');
            await rig.api(
                'POST',
                `/api/session/${id}/permission/${request?.id}/reply`,
                { decision },
            );
            await eventually(() => expect(answers()).toBe(before + 1));
        };
        await reply('always');
        await call();
        await eventually(async () => expect(await pending()).toHaveLength(1));
        await reply('once');
    });
});

it("stops a plugin's servers when it is disabled, without a restart", async () => {
    await eventually(async () =>
        expect((await status())['theirs:more']).toBe('connected'),
    );
    const bare = living('bare');
    expect(bare).toHaveLength(1);
    expect(living('more')).toHaveLength(1);
    const before = readFileSync(CONFIG, 'utf8');
    const on = '[plugins."theirs@m"]\nenabled = ';
    writeFileSync(CONFIG, before.replace(`${on}true`, `${on}false`));
    await eventually(() => expect(living('more')).toEqual([]));
    expect(await status()).not.toHaveProperty('theirs:more');
    // Those of other plugins go on.
    expect(living('bare')).toEqual(bare);
});
