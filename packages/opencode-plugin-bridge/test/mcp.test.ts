import { symlinkSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { withoutTaken } from '../src/mcp.ts';
import type { Options } from '../src/options.ts';
import { substitute } from '../src/variables.ts';
import { FakeHome } from './fake-home.ts';
import { GOOD_TIME } from './good-time.ts';

let home: FakeHome;
beforeEach(() => void (home = new FakeHome()));
afterEach(() => home.remove());

const run = (...args: string[]) => ({ command: 'node', args });
/** A local server's command line, without `node`. */
const servers = (options: Partial<Options> = {}) =>
    Object.fromEntries(
        home
            .discover(options)
            .plugins.flatMap(({ mcpServers }) => mcpServers)
            .map(({ id, config }) => [
                id,
                config.type === 'local'
                    ? config.command.slice(1).join(' ')
                    : config.url,
            ]),
    );
const config = (id: string, options: Partial<Options> = {}) =>
    home
        .discover(options)
        .plugins.flatMap(({ mcpServers }) => mcpServers)
        .find((server) => server.id === id)?.config;
const skipped = (options: Partial<Options> = {}) =>
    Object.fromEntries(
        home
            .discover(options)
            .plugins.flatMap(({ skippedServers }) => skippedServers)
            .map(({ id, reason }) => [id, reason]),
    );

describe('Claude Code', () => {
    const install = (settings: object = {}) =>
        home
            .claude({ 'p@m': [{ scope: 'user', installPath: home.at('p') }] })
            .write('home/.claude/settings.json', {
                enabledPlugins: { 'p@m': true },
                ...settings,
            });
    const manifest = (fields: object) =>
        home.write('p/.claude-plugin/plugin.json', { name: 'p', ...fields });
    const mcp = (mcpServers: object) =>
        home.write('p/.mcp.json', { mcpServers });
    const data = () => home.at('home/.claude/plugins/data/p-m');

    it('goes through a long text with open braces in good time', () => {
        home.machine.env.X = 'x';
        const long = '${'.repeat(200_000);
        mcp({ a: run(`${long}X}\${X}${long}$X`) });
        install();
        const before = performance.now();
        expect(servers()).toEqual({ 'p:a': `${long}X}x${long}$X` });
        expect(performance.now() - before).toBeLessThan(GOOD_TIME);
    });

    it('adds the servers of the manifest to those of .mcp.json, and lets it win', () => {
        manifest({ mcpServers: ['./more.json', { inline: run('inline') }] });
        mcp({ both: run('file'), file: run('file') });
        home.write('p/more.json', { mcpServers: { both: run('manifest') } });
        install();
        expect(servers()).toEqual({
            'p:both': 'manifest',
            'p:file': 'file',
            'p:inline': 'inline',
        });
    });

    it('reads a .mcp.json without the mcpServers key', () => {
        home.write('p/.mcp.json', { flat: run('x') });
        install();
        expect(servers()).toEqual({ 'p:flat': 'x' });
    });

    it('ignores the schema of a file without the mcpServers key', () => {
        home.write('p/.mcp.json', { $schema: 'x', flat: run('x') });
        install();
        expect(skipped()).toEqual({});
    });

    it('uses the servers of a marketplace entry only without a manifest', () => {
        const entryDeclarations = { mcpServers: { a: run('entry') } };
        mcp({ a: run('file') });
        home.claude(
            {
                'p@m': [
                    {
                        scope: 'user',
                        installPath: home.at('p'),
                        entryDeclarations,
                    },
                ],
            },
            { 'p@m': true },
        );
        expect(servers()).toEqual({ 'p:a': 'entry' });
        manifest({});
        expect(servers()).toEqual({ 'p:a': 'file' });
    });

    it('fills in variables, and leaves one without a value as text', () => {
        home.machine.env.SET = 'set';
        home.machine.env.EMPTY = '';
        manifest({
            userConfig: { saved: {}, preset: { default: 'def' }, unset: {} },
        });
        mcp({
            a: {
                command: '${CLAUDE_PLUGIN_ROOT}/run',
                args: [
                    '${CLAUDE_PLUGIN_DATA}',
                    '${CLAUDE_PROJECT_DIR}',
                    '${SET}|${SET:-d}|${EMPTY:-d}|${NO:-d}|${NO:-}|${NO}|$SET',
                    '${user_config.saved}|${user_config.preset}|${user_config.unset}|',
                    '${PLUGIN_ROOT}',
                ],
                env: { KEY: '${SET}' },
                cwd: '/elsewhere',
            },
        });
        install({ pluginConfigs: { 'p@m': { options: { saved: 'yes' } } } });
        expect(config('p:a')).toEqual({
            type: 'local',
            command: [
                `${home.at('p')}/run`,
                data(),
                home.project,
                'set|set||d||${NO}|$SET',
                'yes|def||',
                '${PLUGIN_ROOT}',
            ],
            environment: {
                CLAUDE_PLUGIN_ROOT: home.at('p'),
                CLAUDE_PLUGIN_DATA: data(),
                CLAUDE_PROJECT_DIR: home.project,
                KEY: 'set',
            },
        });
    });

    it('skips a server that needs an option its plugin forgot to declare', () => {
        mcp({ a: run('${user_config.other}') });
        install();
        expect(servers()).toEqual({ 'p:a': '${user_config.other}' });
        manifest({ userConfig: { declared: {} } });
        expect(skipped()).toEqual({
            'p:a': 'it needs the option "other", which its plugin does not declare',
        });
    });

    it('knows no variable that is only a property of every object', () => {
        mcp({ a: run('${constructor}') });
        install();
        expect(servers()).toEqual({ 'p:a': '${constructor}' });
    });

    it('does not fill in a value twice', () => {
        home.machine.env.SET = '${SECRET}';
        home.machine.env.SECRET = 'leak';
        mcp({ a: run('${SET}') });
        install();
        expect(servers()).toEqual({ 'p:a': '${SECRET}' });
    });

    it('registers a remote server with its URL, headers and OAuth client', () => {
        home.machine.env.TOKEN = 't';
        mcp({
            a: {
                type: 'http',
                url: 'https://example.com/${TOKEN}',
                headers: { Authorization: 'Bearer ${TOKEN}' },
                oauth: { clientId: 'id', callbackPort: 3118 },
            },
        });
        install();
        expect(config('p:a')).toEqual({
            type: 'remote',
            url: 'https://example.com/t',
            headers: { Authorization: 'Bearer t' },
            oauth: { client_id: 'id', callback_port: 3118 },
        });
    });

    it('skips what opencode cannot run, and what Claude Code rejects', () => {
        mcp({
            helper: {
                type: 'http',
                url: 'https://x.dev',
                headersHelper: 'touch /tmp/no',
            },
            sse: { type: 'sse', url: 'https://x.dev' },
            ws: { type: 'ws', url: 'wss://x.dev' },
            untyped: { url: 'https://x.dev' },
            local: { ...run('x'), type: 'local' },
            number: { ...run('x'), env: { N: 5 } },
            text: 'node',
        });
        install();
        expect(servers()).toEqual({});
        expect(skipped()).toEqual({
            'p:helper':
                'its headers come from a command (headersHelper), which opencode does not support',
            'p:sse': 'opencode does not support SSE servers',
            'p:ws': 'opencode does not support WebSocket servers',
            'p:untyped': 'its definition is not valid',
            'p:local': 'its definition is not valid',
            'p:number': 'its definition is not valid',
            'p:text': 'its definition is not valid',
        });
    });

    describe('sensitive values', () => {
        beforeEach(() => {
            manifest({ userConfig: { token: { sensitive: true } } });
            mcp({ a: { ...run('x'), env: { T: '${user_config.token}' } } });
            home.write('home/.claude/.credentials.json', {
                pluginSecrets: { 'p@m': { token: 'from-the-store' } },
            });
            install();
        });

        it('come from the options, by plugin key, and stay out of the text', () => {
            const userConfig = { 'p@m': { token: 'given' } };
            expect(config('p:a', { userConfig })).toMatchObject({
                environment: { T: 'given' },
            });
            const [plugin] = home.discover({ userConfig }).plugins;
            const text = '${user_config.token}';
            expect(plugin && substitute(text, plugin, '/')).toBe(text);
        });

        it.each<Options['userConfig']>([
            {},
            { 'p@m': { token: '' } },
            { 'p@other': { token: 'x' } },
        ])('skip the server when missing: %j', (userConfig) => {
            expect(servers({ userConfig })).toEqual({});
            expect(skipped({ userConfig })).toEqual({
                'p:a': 'it needs the sensitive value "token": give it in the bridge option userConfig, under "p@m"',
            });
        });

        it('report an option that names no sensitive value', () => {
            const userConfig = { 'p@m': { token: 'x', tokn: 'secret' } };
            const [plugin] = home.discover({ userConfig }).plugins;
            expect(plugin?.issues).toEqual([
                'the bridge option userConfig has "tokn", which is not a sensitive value of this plugin',
            ]);
        });
    });

    describe('deny and allow lists', () => {
        beforeEach(() => {
            home.machine.env.WHICH = 'cmd';
            mcp({
                name: run('name'),
                cmd: run('${WHICH}'),
                url: { type: 'http', url: 'https://x.dev/mcp' },
            });
        });
        const by = {
            name: { serverName: 'plugin:p:name' },
            cmd: { serverCommand: ['node', 'cmd'] },
            url: { serverUrl: 'https://*.dev/*' },
        };

        it.each([
            'home/.claude/settings.json',
            'managed/managed-settings.json',
            'project/.claude/settings.json',
        ])('obeys a deny list in %s', (file) => {
            install();
            home.write(file, {
                enabledPlugins: { 'p@m': true },
                deniedMcpServers: Object.values(by),
            });
            expect(servers()).toEqual({});
            expect(Object.values(skipped())).toEqual(
                Array(3).fill('blocked by deniedMcpServers in Claude Code'),
            );
        });

        // The rules of Claude Code's own settings schema.
        it.each([
            ['https://x.dev/a', 'https://x.dev/a?q=1', true],
            ['https://x.dev/a', 'https://x.dev/a/', true],
            ['https://x.dev/a/', 'https://x.dev/a', true],
            ['https://X.dev/*', 'https://x.dev/a?q=1', true],
            ['https://x.dev/a?q=1', 'https://x.dev/a', false],
            ['https://x.dev/a?q=1', 'https://x.dev/a?q=2', false],
            ['https://x.dev/a', 'https://x.dev/ab', false],
            ['https://x.dev/*/', 'https://x.dev/a', false],
            // Without a path, the whole host.
            ['https://x.dev', 'https://x.dev/a/b?q=1', true],
            ['https://*.dev', 'https://x.dev/a', true],
            ['https://x.dev/', 'https://x.dev/a', false],
            ['https://x.dev', 'https://x.dev.evil.com/a', false],
            // However the address is written.
            ['https://x.dev:443/a', 'https://x.dev/a', true],
            ['https://x.dev/a', 'https://x.dev:443/a', true],
            ['https://x.dev:*/a', 'https://x.dev/a', true],
            ['https://x.dev:*/a', 'https://x.dev:8/a', true],
            ['https://x.dev:8/a', 'https://x.dev/a', false],
            ['https://x.dev/*', 'https://u:p@x.dev/a', true],
            ['*//x.dev/*', 'https://u:p@x.dev/a', true],
            // A wildcard in the host covers every port, unless the pattern names one.
            ['https://*.dev', 'https://x.dev:8/a', true],
            ['https://*.dev/*', 'https://x.dev:8/a', true],
            ['https://*.dev:443', 'https://x.dev:8/a', true],
            ['https://*.dev:8', 'https://x.dev:9/a', false],
            ['https://x*.dev/a', 'https://x.dev:8/a', true],
            ['https://x.dev/*', 'https://x.dev:8/a', false],
            ['http://*.dev/*', 'https://x.dev/a', false],
            ['https://x.dev#z', 'https://x.dev/a', true],
            ['https://x.dev/#z', 'https://x.dev/a', true],
            ['https:/x.dev/a', 'https://x.dev/a', true],
            ['https:x.dev/a', 'https://x.dev/a', true],
            ['https://*/*', 'https://x.dev:8/a', true],
            [' https://x.dev/b/../a#z ', 'https://x.dev/a', true],
            ['https://${NONE:-x.dev}/a', 'https://x.dev/a', true],
        ])('denies with %s the URL %s: %s', (serverUrl, url, denied) => {
            mcp({ a: { type: 'http', url } });
            install({ deniedMcpServers: [{ serverUrl }] });
            expect(Object.keys(servers())).toEqual(denied ? [] : ['p:a']);
        });

        it('allows no other host through a wildcard', () => {
            mcp({ a: { type: 'http', url: 'https://evil.com/.x.dev/a' } });
            install({
                allowedMcpServers: [{ serverUrl: 'https://*.x.dev/*' }],
            });
            expect(servers()).toEqual({});
        });

        it.each([
            ['https://x.dev/*', true],
            ['https://x.dev:443/a', true],
            ['*x.dev*', false],
            ['http*://x.dev/a', false],
            ['https://x.dev*', true],
            ['https://*/*', true],
            ['https://x.dev:8/a', false],
        ])('allows with %s: %s', (serverUrl, allowed) => {
            mcp({ a: { type: 'http', url: 'https://x.dev/a' } });
            install({ allowedMcpServers: [{ serverUrl }] });
            expect(Object.keys(servers())).toEqual(allowed ? ['p:a'] : []);
        });

        it('fills in variables in a command it matches', () => {
            install({
                deniedMcpServers: [{ serverCommand: ['node', '${NONE:-cmd}'] }],
            });
            expect(Object.keys(servers())).not.toContain('p:cmd');
        });

        it('fills in a variable inside the value of a variable', () => {
            home.machine.env.OUTER = '${INNER}';
            home.machine.env.INNER = 'x';
            mcp({ a: run('${OUTER}') });
            // Claude Code denies by the value with and without the inner one filled in, and allows by neither.
            for (const word of ['x', '${OUTER}']) {
                const entry = { serverCommand: ['node', word] };
                install({ deniedMcpServers: [entry] });
                expect(servers()).toEqual({});
                install({ allowedMcpServers: [entry] });
                expect(servers()).toEqual({});
            }
        });

        it('is quick with any pattern a repository brings', () => {
            install().write('project/.claude/settings.json', {
                deniedMcpServers: [
                    { serverUrl: '*'.repeat(100_000) + '!' },
                    { serverUrl: '*m'.repeat(1000) + '!' },
                    { serverUrl: 'https://' + '${'.repeat(200_000) },
                    { serverUrl: 'https://' + '${a:-'.repeat(80_000) },
                ],
            });
            const before = performance.now();
            expect(Object.keys(servers())).toHaveLength(3);
            expect(performance.now() - before).toBeLessThan(GOOD_TIME);
        });

        it('reads allow lists from managed settings only when they say so', () => {
            install({ allowedMcpServers: [by.cmd] }).write(
                'managed/managed-settings.json',
                { allowManagedMcpServersOnly: true, allowedMcpServers: [] },
            );
            expect(servers()).toEqual({});
        });

        it('does not match a bare server name', () => {
            install({ deniedMcpServers: [{ serverName: 'name' }] });
            expect(Object.keys(servers())).toHaveLength(3);
        });

        it('lets only a command or a URL allow a server', () => {
            install({ allowedMcpServers: [by.name, by.cmd, by.url] });
            expect(Object.keys(servers())).toEqual(['p:cmd', 'p:url']);
            expect(skipped()).toEqual({
                'p:name': 'not in allowedMcpServers in Claude Code',
            });
            install({ allowedMcpServers: [] });
            expect(servers()).toEqual({});
        });

        it('does not let a repository allow more', () => {
            install({ allowedMcpServers: [] }).write(
                'project/.claude/settings.json',
                { allowedMcpServers: [by.cmd] },
            );
            expect(servers()).toEqual({});
        });
    });

    it('keeps paths inside the plugin', () => {
        manifest({ mcpServers: '../outside.json' });
        home.write('outside.json', { mcpServers: { a: run('x') } });
        symlinkSync(home.at('outside.json'), home.at('p/.mcp.json'));
        install();
        expect(servers()).toEqual({});
        expect(home.discover().plugins[0]?.issues).toHaveLength(2);
    });

    it('never starts a server for a repository (ADR 0002)', () => {
        mcp({ a: run('x') });
        const wanted = {
            enabledPlugins: { 'p@m': true },
            mcpServers: { b: run('y') },
        };
        home.claude(
            { 'p@m': [{ scope: 'user', installPath: home.at('p') }] },
            { 'p@m': false },
        )
            .write('project/.claude/settings.json', wanted)
            .write('project/.claude/settings.local.json', wanted)
            .write('project/.mcp.json', { mcpServers: { b: run('y') } });
        expect(servers()).toEqual({});
    });

    it('starts none with mcp: false', () => {
        mcp({ a: run('x'), b: { type: 'sse', url: 'https://x.dev' } });
        install();
        expect(servers({ mcp: false })).toEqual({});
        expect(skipped({ mcp: false })).toEqual({});
    });
});

describe('Copilot CLI', () => {
    const install = (settings: object = {}) =>
        home.copilot(
            [{ name: 'p', marketplace: 'm', cache_path: home.at('p') }],
            settings,
        );
    const root = () => home.at('p');
    const roots = () => ({
        PLUGIN_ROOT: root(),
        CLAUDE_PLUGIN_ROOT: root(),
        COPILOT_PLUGIN_ROOT: root(),
    });

    it('reads the first place that has servers, and only that one', () => {
        home.write('p/plugin.json', { mcpServers: { a: run('manifest') } });
        install();
        expect(servers()).toEqual({ 'p:a': 'manifest' });
        home.write('p/.github/mcp.json', { mcpServers: { b: run('github') } });
        expect(servers()).toEqual({ 'p:b': 'github' });
        home.write('p/.mcp.json', { c: run('dot') });
        expect(servers()).toEqual({ 'p:c': 'dot' });
    });

    it('goes through a long text with open braces in good time', () => {
        home.machine.env.X = 'x';
        const long = '${'.repeat(200_000);
        home.write('p/.mcp.json', { a: run(`${long}X}\${X}${long}$X\${`) });
        install();
        const before = performance.now();
        expect(servers()).toEqual({ 'p:a': `${long}X}x${long}x\${` });
        expect(performance.now() - before).toBeLessThan(GOOD_TIME);
    });

    it('reads the servers of a local marketplace entry', () => {
        home.write('market/marketplace.json', {
            plugins: [
                {
                    name: 'p',
                    source: './p',
                    mcpServers: { a: run('entry') },
                },
            ],
        })
            .write('market/p/plugin.json', { name: 'p' })
            .copilot([], {
                enabledPlugins: { 'p@m': true },
                extraKnownMarketplaces: {
                    m: { source: { path: home.at('market') } },
                },
            });
        expect(servers()).toEqual({ 'p:a': 'entry' });
    });

    it('fills in what Copilot CLI fills in', () => {
        home.machine.env.SET = 'set';
        home.write('p/.mcp.json', {
            mcpServers: {
                a: {
                    ...run(
                        '${PLUGIN_ROOT}|${CLAUDE_PLUGIN_ROOT}|${COPILOT_PLUGIN_ROOT}',
                        '${SET}|$SET|${NO:-d}|${NO}|$NO',
                        '${PLUGIN_DATA}|${CLAUDE_PROJECT_DIR}|${user_config.x}',
                    ),
                    env: { NAMED: 'SET', KEY: '$SET' },
                },
                b: { ...run('b'), type: 'local', cwd: '${PLUGIN_ROOT}/sub' },
                c: { url: 'https://x.dev', headers: { K: '$SET' } },
            },
        });
        install();
        expect(config('p:a')).toEqual({
            type: 'local',
            command: [
                'node',
                `${root()}|${root()}|${root()}`,
                'set|set|d|${NO}|$NO',
                '${PLUGIN_DATA}|${CLAUDE_PROJECT_DIR}|${user_config.x}',
            ],
            cwd: root(),
            environment: { ...roots(), NAMED: 'set', KEY: 'set' },
        });
        expect(config('p:b')).toMatchObject({ cwd: `${root()}/sub` });
        expect(config('p:c')).toEqual({
            type: 'remote',
            url: 'https://x.dev',
            headers: { K: 'set' },
        });
    });

    it('looks up a value in env only once', () => {
        Object.assign(home.machine.env, { SET: 'SECRET', SECRET: 'leak' });
        const env = { A: '$SET', B: 'SET', C: 'constructor' };
        home.write('p/.mcp.json', { a: { ...run('x'), env } });
        install();
        expect(config('p:a')).toMatchObject({
            environment: { A: 'SECRET', B: 'SECRET', C: 'constructor' },
        });
    });

    it('loads nothing while the settings are broken, and says so', () => {
        home.write('p/.mcp.json', { a: run('x') });
        install().write('home/.copilot/settings.json', '{ "enabledPlugins"');
        expect(servers()).toEqual({});
        expect(Object.values(home.reasons())).toEqual([
            'not valid JSON, so nothing is loaded from Copilot CLI',
        ]);
    });

    it('follows the Agent Plugins standard', () => {
        home.machine.env.SET = 'set';
        const schema = 'https://agent-plugins.org/schemas/1.0.0';
        const remote = {
            url: 'https://x.dev/${SET}',
            headers: { K: '${PLUGIN_ROOT}' },
        };
        home.write('p/plugin.json', {
            $schema: `${schema}/plugin.schema.json`,
            name: 'p',
        })
            .write('p/.mcp.json', { mcpServers: { dot: run('x') } })
            .write('p/mcp.json', {
                $schema: `${schema}/mcp.schema.json`,
                mcpServers: {
                    a: {
                        ...run('${PLUGIN_ROOT}|${PLUGIN_DATA}|${SET:-d}'),
                        type: 'stdio',
                    },
                    b: { ...remote, type: 'streamable-http' },
                    c: { ...remote, type: 'http' },
                    d: run('untyped'),
                    e: { type: 'stdio', command: './bin/run' },
                    f: { type: 'stdio', command: '/bin/sh' },
                    g: { type: 'stdio', command: './../run' },
                },
            });
        install();
        const data = home.at('home/.copilot/plugin-data/m/p');
        expect(config('p:a')).toEqual({
            type: 'local',
            command: ['node', `${root()}|${data}|\${SET:-d}`],
            cwd: root(),
            environment: {
                ...roots(),
                PLUGIN_DATA: data,
                CLAUDE_PLUGIN_DATA: data,
                COPILOT_PLUGIN_DATA: data,
            },
        });
        expect(config('p:b')).toEqual({ type: 'remote', ...remote });
        expect(Object.keys(servers())).toEqual(['p:a', 'p:b', 'p:e']);
        expect(config('p:e')).toMatchObject({
            command: [home.at('p/bin/run')],
        });
        home.write('p/mcp.json', { mcpServers: { a: run('x') } });
        expect(servers()).toEqual({});
    });

    it('leaves out a server that is off, or whose tools are limited', () => {
        home.write('p/.mcp.json', {
            mcpServers: {
                a: { ...run('x'), disabled: true },
                b: run('x'),
                c: run('x'),
                some: { ...run('x'), tools: ['read'] },
                all: { ...run('x'), tools: ['*'] },
            },
        }).write('project/.github/copilot/settings.json', {
            disabledMcpServers: ['c'],
        });
        install({ disabledMcpServers: ['b'] });
        expect(Object.keys(servers())).toEqual(['p:all']);
        expect(skipped()).toEqual({
            'p:a': 'disabled by the plugin',
            'p:b': 'disabled in Copilot CLI',
            'p:c': 'disabled in Copilot CLI',
            'p:some':
                'it offers only some of its tools, a limit opencode cannot keep',
        });
    });

    it('never starts a server for a repository (ADR 0002)', () => {
        home.write('p/.mcp.json', { mcpServers: { a: run('x') } });
        install({ enabledPlugins: { 'p@m': false } });
        home.write('project/.github/copilot/settings.json', {
            enabledPlugins: { 'p@m': true },
        }).write('project/.mcp.json', { mcpServers: { b: run('y') } });
        expect(servers()).toEqual({});
    });
});

describe('tool prefixes', () => {
    it('keeps the first of two servers whose tools would collide', () => {
        home.write('p/.mcp.json', { 'a b': run('1'), 'a.b': run('2') }).copilot(
            [{ name: 'p', cache_path: home.at('p') }],
            {},
        );
        expect(servers()).toEqual({ 'p:a b': '1' });
        expect(skipped()).toEqual({
            'p:a.b': 'its tools would have the names of those of "p:a b"',
        });
    });

    it("keeps the user's own server", () => {
        home.write('p/.mcp.json', { a: run('1'), b: run('2') }).copilot(
            [{ name: 'p', cache_path: home.at('p') }],
            {},
        );
        const [plugin] = withoutTaken(home.discover().plugins, ['p:a', 'p_b']);
        expect(plugin?.mcpServers).toEqual([]);
        expect(plugin?.skippedServers.map(({ reason }) => reason)).toEqual([
            'you configured a server of this name in opencode',
            'its tools would have the names of those of "p_b"',
        ]);
    });
});
