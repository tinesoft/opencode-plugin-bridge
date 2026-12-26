import { afterAll, beforeAll, expect, it } from 'vitest';
import { Rig } from './rig.ts';

// Which servers the user's, project's and local settings leave, in Claude Code and in the bridge.
// Hosts are loopback only: Claude Code connects to the servers it isn't told to block.

const http = (url: string) => ({ type: 'http', url });
const sleep = (time: string) => ({ command: 'sleep', args: [time] });
const SERVERS = {
    cmd: sleep('91'),
    root: { command: '${CLAUDE_PLUGIN_ROOT}/x', args: ['1'] },
    preset: sleep('${UNSET:-92}'),
    nested: sleep('${OUTER}'),
    noargs: { command: 'true' },
    plain: http('http://127.0.0.1:9/a'),
    slash: http('http://127.0.0.1:9/b/'),
    query: http('http://127.0.0.1:9/c?k=1'),
    host: http('http://127.0.0.1:9'),
    upper: http('HTTP://LOCALHOST:9/Dd'),
    fragment: http('http://127.0.0.1:9/e#f'),
    port: http('http://127.0.0.2:80/p'),
    dots: http('http://127.0.0.1:9/x/../a2'),
    encoded: http('http://127.0.0.1:9/%61b'),
    user: http('http://u:p@127.0.0.1:9/z'),
    variable: http('http://${UNSET:-127.0.0.1}:9/env'),
    name: http('http://m.x.localhost/a'),
    name9: http('http://m.x.localhost:9/a'),
    name9root: http('http://m.x.localhost:9/'),
    tls: http('https://m.x.localhost/a'),
    tls8443: http('https://m.x.localhost:8443/a'),
};
const ON_9 = 'dots encoded fragment host plain query slash user variable'.split(
    ' ',
);

const NAMES = [
    'plugin:r:cmd',
    'cmd',
    'r:cmd',
    'plugin_r_cmd',
    'plugin:r:*',
    'PLUGIN:R:CMD',
];
const COMMANDS = [
    ['sleep', '91'],
    ['sleep', '92'],
    ['sleep', '${UNSET:-92}'],
    ['sleep', '${UNSET}'],
    ['sleep', '93'],
    ['sleep', '${OUTER}'],
    ['ROOT/x', '1'],
    ['${CLAUDE_PLUGIN_ROOT}/x', '1'],
    ['true'],
    ['sleep'],
    ['/bin/sleep', '91'],
];
const URLS = [
    '*',
    '*a',
    '127.0.0.1:9/a',
    '*127.0.0.1*',
    '*127.0.0.1:9/a',
    '*//127.0.0.1:9/*',
    '*://127.0.0.1:9/a',
    'http*://127.0.0.1:9/a',
    'http:*',
    'http:/*',
    'http://*',
    'http://*/*',
    'http://*:*/*',
    'http://*:9',
    'http://*@127.0.0.1:9/*',
    'http://127.0.0.1',
    'http://127.0.0.1*',
    'http://127.0.0.1:9',
    'http://127.0.0.1:9*',
    'http://127.0.0.1:9?x',
    'http://127.0.0.1:9/',
    'http://127.0.0.1:9/*',
    'http://127.0.0.1:*/*',
    'http://127.0.0.1:9/a',
    'http://127.0.0.1:9/a2',
    'http://127.0.0.1:9/ab',
    'http://127.0.0.1:9/%61',
    'http://127.0.0.1:9/%61b',
    'http://127.0.0.1:9/a#z',
    ' http://127.0.0.1:9/a ',
    'http://127.0.0.1:9/x/../a',
    'http://127.0.0.1:9/b',
    'http://127.0.0.1:9/b*/',
    'http://127.0.0.1:9/c',
    'http://127.0.0.1:9/c?k=2',
    'http://127.0.0.1:9/c?*',
    'http://127.0.0.1:9/e',
    'http://127.0.0.1:9/e#f',
    'http://127.0.0.1:9/z',
    'http://127.0.0.1:9/env',
    'http://127.0.0.1:09/a',
    'HTTP://127.0.0.1:9/A',
    'http://127.1:9/a',
    'http://${UNSET:-127.0.0.1}:9/a',
    'http://localhost:9/dd',
    'http://127.0.0.*:9',
    'http://127.0.0.*:9/a',
    'http://127.*.0.1:9/*',
    'http://*.0.0.1',
    'http://*.0.0.2/p',
    'http://127.0.0.2',
    'http://127.0.0.2/p',
    'http://127.0.0.2:80',
    'http://127.0.0.2:80/p',
    'http://127.0.0.2:*',
    'http://127.0.0.2:*/p',
    'http://m.x.localhost',
    'http://m.x.localhost:',
    'http://m.x.localhost#z',
    'http://m.x.localhost/#z',
    'http:/m.x.localhost/a',
    'http:m.x.localhost/a',
    'http:\\\\m.x.localhost/a',
    '*.x.localhost',
    'http://*.x.localhost',
    'http://*.x.localhost/*',
    'http://*.x.localhost:9',
    'http://*.x.localhost:443',
    'http://*.X.localhost/A',
    'http://m.*.localhost/a',
    'http://m*.x.localhost/a',
    'https://*.x.localhost',
    'https://*.x.localhost:443',
];

type Settings = Record<string, unknown>;
interface Case {
    user?: Settings;
    project?: Settings;
    local?: Settings;
}
const deny = (...deniedMcpServers: unknown[]) => ({ deniedMcpServers });
const allow = (...allowedMcpServers: unknown[]) => ({ allowedMcpServers });
const command = (...serverCommand: string[]) => ({ serverCommand });
const CMD = command('sleep', '91');
const NAME = { serverName: 'plugin:r:cmd' };

const cases: Record<string, Case> = {
    nothing: {},
    'deny in the project': { project: deny(CMD) },
    'deny in the local settings': { local: deny(CMD) },
    'allow in the project': { project: allow(CMD) },
    'allow in the local settings': { local: allow(CMD) },
    'allow nothing': { user: allow() },
    'allow nothing in the project': { project: allow() },
    'allow more in the project': {
        user: allow(CMD),
        project: allow(command('sleep', '92')),
    },
    'allow a name and a command': {
        user: allow(NAME, command('sleep', '92')),
    },
    'allow a name and a URL': {
        user: allow(NAME, { serverUrl: 'http://127.0.0.1:9/*' }),
    },
    'deny an entry with two kinds': {
        user: deny({ ...NAME, ...command('x') }, command('sleep', '92')),
    },
    'deny an entry with a note': { user: deny({ ...NAME, note: 1 }) },
    'deny a text': { user: deny('cmd', CMD) },
    'deny no list': { user: { deniedMcpServers: NAME } },
    'allow no list': { user: { allowedMcpServers: 'x' } },
    'allow a text': { user: allow('cmd') },
    'allow an empty entry': { user: allow({}) },
};
for (const entry of [
    ...NAMES.map((serverName) => ({ serverName })),
    ...COMMANDS.map((parts) => command(...parts)),
    ...URLS.map((serverUrl) => ({ serverUrl })),
]) {
    const text = String(Object.values(entry)[0]);
    cases[`deny ${text}`] = { user: deny(entry) };
    cases[`allow ${text}`] = { user: allow(entry) };
}

/** Servers that Claude Code starts and the bridge doesn't. The bridge may be stricter, never weaker. */
const STRICTER: Record<string, string[]> = {
    // A repository can't allow more than the user (ADR 0002).
    'allow more in the project': ['cmd', 'preset'],
    'deny an entry with two kinds': ['cmd'],
    // Claude Code compares paths by case.
    'deny http://localhost:9/dd': ['upper'],
    'deny HTTP://127.0.0.1:9/A': ['plain'],
    'deny http://*.X.localhost/A': ['name', 'name9'],
    // Patterns without a clear scheme, host or port.
    'deny *127.0.0.1*': ON_9,
    'deny http://127.0.0.1:9*': ON_9,
    'deny *127.0.0.1:9/a': ['plain'],
    'deny http*://127.0.0.1:9/a': ['plain'],
    'deny *a': ['name', 'name9', 'plain', 'tls', 'tls8443'],
    'allow *://127.0.0.1:9/a': ['plain'],
    'allow *//127.0.0.1:9/*': ON_9.filter((name) => name !== 'slash'),
    'allow http:*': [
        ...ON_9,
        'name',
        'name9',
        'name9root',
        'port',
        'upper',
    ].sort(),
    'allow http://*.0.0.2/p': ['port'],
    'allow http://127.*.0.1:9/*': ON_9.filter((name) => name !== 'slash'),
};

const rigs = Array.from(
    { length: 8 },
    () => new Rig({ OUTER: '${INNER}', INNER: '93' }),
);
/** The rigs that no test is using. There are as many as `maxConcurrency`. */
const free = [...rigs];

beforeAll(async () => {
    await Promise.all(
        rigs.map(async (rig) => {
            rig.write('m/.claude-plugin/marketplace.json', {
                name: 'm',
                owner: { name: 'Test' },
                plugins: [{ name: 'r', source: './r' }],
            });
            rig.write('m/r/.claude-plugin/plugin.json', {
                name: 'r',
                version: '1.0.0',
                mcpServers: SERVERS,
            });
            await rig.cli(
                'claude',
                'plugin',
                'marketplace',
                'add',
                `${rig.root}/m`,
            );
            await rig.cli('claude', 'plugin', 'install', 'r@m');
        }),
    );
});
afterAll(() => rigs.forEach((rig) => rig.stop()));

it('names only cases that exist', () => {
    expect(Object.keys(cases)).toEqual(
        expect.arrayContaining(Object.keys(STRICTER)),
    );
});

it.concurrent.each(Object.entries(cases))(
    '%s',
    async (name, { user, project = {}, local = {} }) => {
        const rig = free.pop();
        if (!rig) throw new Error('More tests at once than rigs');
        try {
            const write = (file: string, settings: Settings) =>
                rig.write(
                    file,
                    JSON.stringify(settings).replaceAll(
                        '"ROOT/',
                        `"${rig.root}/m/r/`,
                    ),
                );
            write('home/.claude/settings.json', {
                extraKnownMarketplaces: {
                    m: {
                        source: { source: 'directory', path: `${rig.root}/m` },
                    },
                },
                enabledPlugins: { 'r@m': true },
                ...user,
            });
            write('project/.claude/settings.json', project);
            write('project/.claude/settings.local.json', local);
            const [init, list] = await Promise.all([
                rig.claudeInit(),
                rig.bridge('list', '--json'),
            ]);
            const claude = init.mcp_servers
                .map((server) => server.name.replace('plugin:r:', ''))
                .sort();
            const bridge = (
                JSON.parse(list) as {
                    plugins: { mcpServers: { id: string }[] }[];
                }
            ).plugins
                .flatMap(({ mcpServers }) => mcpServers)
                .map(({ id }) => id.replace('r:', ''));
            expect({
                weaker: bridge.filter((id) => !claude.includes(id)),
                stricter: claude.filter((id) => !bridge.includes(id)),
            }).toEqual({ weaker: [], stricter: STRICTER[name] ?? [] });
        } finally {
            free.push(rig);
        }
    },
);
