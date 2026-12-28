import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeHome } from './fake-home.ts';

// What Codex CLI 0.180.0 does with these is pinned in `e2e/codex-mcp.e2e.ts`.

let home: FakeHome;
let root: string;
beforeEach(() => {
    home = new FakeHome();
    root = home.codexPlugin('x');
    home.codex(X);
});
afterEach(() => home.remove());

const X = '[plugins."x@m"]\n';
const S = '[plugins."x@m".mcp_servers.s]\n';
const SCHEMAS = 'https://agent-plugins.org/schemas/1.0.0';
const windows = process.platform === 'win32';

/** Writes the plugin's own `.mcp.json`. */
const servers = (mcpServers: object) =>
    home.write(`${root}/.mcp.json`, { mcpServers });
/** Makes the plugin an Agent Plugins package with these servers. */
const standard = (mcpServers: object, rest: object = {}) =>
    home
        .write(`${root}/plugin.json`, {
            $schema: `${SCHEMAS}/plugin.schema.json`,
            name: 'x',
        })
        .write(`${root}/mcp.json`, {
            $schema: `${SCHEMAS}/mcp.schema.json`,
            mcpServers,
            ...rest,
        });

const plugin = (key = 'x@m') => {
    const found = home.discover().plugins.find((item) => item.key === key);
    if (!found) throw new Error(JSON.stringify(home.reasons()));
    return found;
};
const ids = (key?: string) => plugin(key).mcpServers.map(({ id }) => id);
const skipped = (key?: string) =>
    Object.fromEntries(
        plugin(key).skippedServers.map(({ id, reason }) => [id, reason]),
    );
const configOf = (id = 'x:s') => {
    const found = plugin().mcpServers.find((item) => item.id === id);
    if (!found) throw new Error(JSON.stringify(skipped()));
    return found.config;
};
/** How a local server starts, without what keeps opencode's environment from it. */
const local = (id?: string) => {
    const config = configOf(id);
    if (config.type !== 'local') throw new Error('not local');
    const { command, cwd, environment } = config;
    // The shell, its script and what that takes come first.
    const start = command[0] === '/bin/sh' ? 7 : 0;
    // On Windows, the variables that opencode has come along empty instead.
    const theirs = windows
        ? Object.keys(home.machine.env)
        : ['SHELLOPTS', 'OPTIND'];
    const own = Object.fromEntries(
        Object.entries(environment).filter(
            ([name, value]) => !(theirs.includes(name) && (!windows || !value)),
        ),
    );
    return { command: command.slice(start), cwd, environment: own };
};
interface Started {
    env?: Record<string, string>;
    args?: string[];
    pid?: number;
    /** The process that opencode started. */
    shell?: number;
    status?: number | null;
    stderr: string;
}
/** Starts a local server as opencode does, and gives what it got. `later` is set after discovery. */
const start = (
    later: Record<string, string> = {},
    id?: string,
    /** What `/bin/sh` is, which differs between systems. */
    shell?: string,
): Started => {
    const config = configOf(id);
    if (config.type !== 'local') throw new Error('not local');
    const [file = '', ...args] = config.command;
    const { stdout, stderr, status, pid } = spawnSync(shell ?? file, args, {
        argv0: file,
        env: { ...home.machine.env, ...later, ...config.environment },
        encoding: 'utf8',
    });
    if (status !== 0) return { status, stderr };
    const started = JSON.parse(stdout) as Started;
    // macOS itself sets this one in a program that starts, and nothing here has it.
    if (process.platform === 'darwin')
        delete started.env?.__CF_USER_TEXT_ENCODING;
    return { ...started, shell: pid, stderr };
};
/** A server that tells what it got. */
const REPORT = {
    command: process.execPath,
    args: [
        '-e',
        'console.log(JSON.stringify({ env: process.env, args: process.argv.slice(1), pid: process.pid }))',
        '--',
    ],
};

describe('where servers are found', () => {
    const a = { command: 'a' };
    const manifest = (mcpServers: unknown) =>
        home.write(`${root}/.codex-plugin/plugin.json`, {
            name: 'x',
            mcpServers,
        });

    it('reads .mcp.json, with or without a key around the servers', () => {
        servers({ s: a });
        expect(ids()).toEqual(['x:s']);
        home.write(`${root}/.mcp.json`, { bare: a });
        expect(ids()).toEqual(['x:bare']);
        expect(plugin().notCarriedOver).toEqual([]);
    });

    it.each([
        ['an object', { o: a }, ['x:o']],
        ['an empty object', {}, []],
        ['a path', './more.json', ['x:more']],
        ['a path without a file', './none.json', []],
        ['a path without ./', 'more.json', ['x:s']],
        ['a list', ['./more.json'], ['x:s']],
    ])('takes one place only: %s in the manifest', (_what, value, expected) => {
        servers({ s: a });
        home.write(`${root}/more.json`, { mcpServers: { more: a } });
        manifest(value);
        expect(ids()).toEqual(expected);
    });

    it.each(['{nope', '// c\n{"mcpServers":{"s":{"command":"a"}}}'])(
        'has no servers from a file that is no JSON, and says so: %s',
        (text) => {
            home.write(`${root}/.mcp.json`, text);
            expect(ids()).toEqual([]);
            expect(plugin().issues).toEqual([
                expect.stringContaining('not a valid MCP file'),
            ]);
        },
    );

    it('reads only mcp.json of an Agent Plugins package, with its schema', () => {
        const s = { type: 'stdio', command: 'a' };
        servers({ legacy: a });
        standard({ s });
        expect(ids()).toEqual(['x:s']);
        for (const rest of [{ $schema: undefined }, { more: 1 }]) {
            standard({ s }, rest);
            expect(ids()).toEqual([]);
            expect(plugin().issues).toHaveLength(1);
        }
    });

    it.skipIf(windows)('follows no link out of the plugin', () => {
        home.write('else.json', { mcpServers: { s: a } });
        symlinkSync(home.at('else.json'), home.at(root, '.mcp.json'));
        expect(ids()).toEqual([]);
        expect(plugin().issues[0]).toContain('outside the plugin');
    });

    it('skips the whole plugin when its file is refused', () => {
        home.write(`${root}/.mcp.json`, ' '.repeat(2 * 1024 * 1024 + 1));
        expect(home.reasons()['codex:x@m']).toContain('is over 2 MB');
    });
});

describe('how a local server starts', () => {
    it("starts one in the project, or else in a folder relative to the plugin's", () => {
        servers({
            s: { type: 'stdio', command: 'a', args: ['${NO}', '$1'] },
            in: { command: './run', cwd: '.' },
            out: { command: 'a', cwd: '../..' },
            gone: { command: 'a', cwd: 'none' },
            loose: { command: './run' },
        });
        expect(local()).toEqual({
            command: ['a', '${NO}', '$1'],
            cwd: undefined,
            environment: {},
        });
        expect(local('x:in').cwd).toBe(home.at(root));
        expect(local('x:out').cwd).toBe(home.at(root, '../..'));
        expect(skipped()).toEqual({
            'x:gone': expect.stringContaining('its folder does not exist'),
            'x:loose': expect.stringContaining('looked for in the project'),
        });
    });

    it('starts one of an Agent Plugins package in the plugin, with its variables', () => {
        home.write(`${root}/run.sh`, '');
        standard({
            s: {
                type: 'stdio',
                command: './run.sh',
                args: ['${PLUGIN_ROOT}/a', '${PLUGIN_DATA}', '${NO}'],
                env: { E: '${PLUGIN_ROOT}' },
            },
        });
        const { dataDir } = plugin();
        expect(local()).toEqual({
            command: [
                home.at(root, 'run.sh'),
                // The variable is filled in, and the rest left as it is.
                `${home.at(root)}/a`,
                dataDir,
                '${NO}',
            ],
            cwd: home.at(root),
            environment: {
                PLUGIN_ROOT: home.at(root),
                PLUGIN_DATA: dataDir,
                E: home.at(root),
            },
        });
        // SHA-256 of "m", a NUL and "x".
        expect(path.basename(dataDir)).toBe(
            '641d56e99de5013f595b5833dcb36bdf407d0261e6e450e0753e607f4fb33325',
        );
    });

    it('needs the data folder, which only Codex CLI makes', () => {
        standard({ s: { type: 'stdio', command: 'a', cwd: '${PLUGIN_DATA}' } });
        expect(skipped()['x:s']).toContain('start it once in Codex CLI');
        const { dataDir } = plugin();
        expect(home.discover().watched).toContain(dataDir);
        mkdirSync(dataDir, { recursive: true });
        expect(local().cwd).toBe(dataDir);
    });

    it.each([
        ['an absolute command', { command: '/bin/a' }],
        ['a command outside', { command: './../a' }],
        ['a folder outside', { command: 'a', cwd: '${PLUGIN_ROOT}/../..' }],
        ['a folder in no form', { command: 'a', cwd: 'sub' }],
        ['a variable of its own', { command: 'a', env: { PLUGIN_ROOT: '/' } }],
        ['an unknown field', { command: 'a', enabled: true }],
        ['no type', { command: 'a', type: undefined }],
        ['another type', { command: 'a', type: 'http' }],
    ])('refuses %s in an Agent Plugins package', (_what, spec) => {
        standard({
            s: { type: 'stdio', ...spec },
            k: { type: 'stdio', command: 'a' },
        });
        expect(skipped()).toEqual({ 'x:s': 'its definition is not valid' });
        expect(ids()).toEqual(['x:k']);
    });

    it.each([
        ['neither command nor url', { args: ['a'] }],
        ['both', { command: 'a', url: 'https://a.test' }],
        ['a token in the file', { url: 'https://a.test', bearer_token: 'x' }],
        ['a text for the arguments', { command: 'a', args: 'x' }],
        ['a number in env', { command: 'a', env: { A: 1 } }],
        ['headers of a local one', { command: 'a', http_headers: {} }],
        [
            'an unknown source',
            { command: 'a', env_vars: [{ name: 'A', source: 'b' }] },
        ],
        ['a switch of a wrong type', { command: 'a', enabled: 'no' }],
        [
            'an unknown approval mode',
            { command: 'a', default_tools_approval_mode: 'deny' },
        ],
        ['no object', 'a'],
    ])('leaves out one that is not valid, and no other: %s', (_what, s) => {
        servers({ s, k: { command: 'a' } });
        expect(skipped()).toEqual({ 'x:s': 'its definition is not valid' });
        expect(ids()).toEqual(['x:k']);
    });

    it('does not start one whose name Codex CLI refuses', () => {
        servers({ 'a b': { command: 'a' } });
        expect(skipped()['x:a b']).toContain('name');
    });

    it.each([
        ['args', { command: 'a', args: ['${CLAUDE_PLUGIN_ROOT}/s.mjs'] }],
        ['env', { command: 'a', env: { A: 'b/${PLUGIN_DATA}' } }],
        ['command', { command: '${CLAUDE_PLUGIN_ROOT}/a' }],
        ['cwd', { command: 'a', cwd: '${CLAUDE_PLUGIN_ROOT}' }],
        ['a shell line', { command: 'sh', args: ['-c', 'cd $PLUGIN_ROOT'] }],
        ['url', { url: 'https://a.test/${CLAUDE_PROJECT_DIR}' }],
        [
            'a header',
            { url: 'https://a.test', http_headers: { A: '${PLUGIN_ROOT}' } },
        ],
    ])(
        'skips one with a path variable that stays as text: in %s',
        (_what, s) => {
            servers({ s });
            expect(skipped()['x:s']).toMatch(
                /^it holds "\$\{?\w+\}?", which Codex CLI leaves as text$/,
            );
        },
    );

    it('takes a path variable of an Agent Plugins package that Codex CLI knows, and no other', () => {
        const s = (text: string) =>
            standard({ s: { type: 'stdio', command: 'a', args: [text] } });
        s('cd $PLUGIN_ROOT');
        expect(ids()).toEqual(['x:s']);
        s('${CLAUDE_PLUGIN_ROOT}');
        expect(skipped()['x:s']).toContain('"${CLAUDE_PLUGIN_ROOT}"');
    });

    it('passes on the limits of time', () => {
        servers({
            s: { command: 'a', startup_timeout_sec: 1.5, tool_timeout_sec: 90 },
        });
        expect(configOf()).toMatchObject({
            timeout: { startup: 1500, execution: 90_000 },
        });
    });
});

describe.skipIf(windows)('the environment of a local server', () => {
    beforeEach(() => {
        home.machine.env = {
            ...home.machine.env,
            HOME: '/h',
            PATH: '/bin',
            LC_ALL: 'C',
            SECRET: 's3cret',
            OTHER: 'o',
            OPENAI_IDENTITY_TOKEN_FILE: '/t',
            NODE_EXTRA_CA_CERTS: '',
            SSL_CERT_FILE: '/ca',
            PIP_CERT: 'my certs/ca',
        };
    });
    const always = {
        HOME: '/h',
        PATH: '/bin',
        LC_ALL: 'C',
        SSL_CERT_FILE: '/ca',
        PIP_CERT: path.resolve('my certs/ca'),
    };

    it('is that of Codex CLI, not that of opencode', () => {
        servers({ s: { ...REPORT, env: { A: 'b' } } });
        expect(start()).toMatchObject({ stderr: '' });
        expect(start().env).toEqual({ ...always, A: 'b' });
        expect(local().environment).toEqual({ A: 'b' });
    });

    it('is decided when the server starts, not at discovery', () => {
        servers({ s: { ...REPORT, env_vars: ['NAMED'] } });
        const { env } = start({
            LATE: 'l',
            NAMED: 'n',
            TZ: '',
            HOME: '/new',
            CURL_CA_BUNDLE: '',
        });
        expect(env).toEqual({ ...always, NAMED: 'n', TZ: '', HOME: '/new' });
    });

    it('has none of the variables with an odd name or value', () => {
        servers({ s: { ...REPORT, env_vars: ['TEXT'] } });
        const TEXT = 'a\nPATH=/evil\nHOME\n x.y=1\n* $(id) `id`\n';
        const { env, stderr } = start({
            TEXT,
            MORE: TEXT,
            'a.b': TEXT,
            '-x': '1',
            'A B': '1',
            é: '1',
            'n\nl': '1',
            'BASH_FUNC_f%%': '() { echo;\n x=1; }',
            IFS: 'aeH',
            PWD: '/w',
            OLDPWD: '/',
            SHLVL: '3',
            UID: '1',
            ENV: '/none',
            _b_ok: '1',
            _b_other: '1',
        });
        expect(env).toEqual({ ...always, TEXT });
        expect(stderr).toBe('');
    });

    it('has the variables of its own as they are, whatever their name', () => {
        const env = {
            A: '1 \n $B \'"',
            PWD: '/mine',
            SHLVL: '7',
            'npm_config_//a.test/:_auth': '${HOME} "x" \\n #',
            "it's \\": 'y',
        };
        servers({ s: { ...REPORT, env } });
        expect(start({ A: 'not this' }).env).toEqual({ ...always, ...env });
        const config = configOf();
        expect(config.type === 'local' && config.command.join()).not.toContain(
            '${HOME} "x"',
        );
    });

    it('comes with the arguments as they are, in the process that opencode started', () => {
        const args = ['-u', 'A=b', '', 'a\nb', '$HOME `id`', '*', '--'];
        servers({ s: { ...REPORT, args: [...REPORT.args, ...args] } });
        const { shell, ...found } = start({ 'a.b': '1' });
        expect(found).toMatchObject({ args, pid: shell });
    });

    it.each(
        ['/bin/sh', '/bin/bash', '/bin/dash', '/bin/zsh'].filter((file) =>
            existsSync(file),
        ),
    )('starts whatever shell options are exported: %s', (shell) => {
        servers({ s: REPORT });
        const found = {
            env: start({}, undefined, shell).env,
            stderr: '',
        };
        expect(found.env).not.toHaveProperty('SHELLOPTS');
        expect(found.env).not.toHaveProperty('OPTIND');
        const all: Record<string, string>[] = [
            { SHELLOPTS: 'errexit' },
            { SHELLOPTS: 'noexec' },
            { SHELLOPTS: 'xtrace:verbose:allexport', PS4: '$(echo s3cret)' },
            { OPTIND: 's3cret' },
        ];
        for (const later of all)
            expect(
                start(later, undefined, shell),
                JSON.stringify(later),
            ).toMatchObject(found);
    });

    it('starts in good time with many variables that no shell can hold', () => {
        servers({ s: REPORT });
        const timeWith = (count: number) => {
            const names = Array.from({ length: count }, (_, i) => `a.${i}`);
            const many = Object.fromEntries(names.map((name) => [name, 'x']));
            const before = performance.now();
            const { env } = start(many, undefined, '/bin/bash');
            const time = performance.now() - before;
            expect(env).toEqual(always);
            return time;
        };
        // Compared with itself, as a runner can be ten times slower than another. The better of two, as it can be busy
        // for a moment. Four times as many take 3 to 8 times as long. It was 50 times, a minute for some hundreds.
        const best = (count: number) =>
            Math.min(timeWith(count), timeWith(count));
        expect(best(300) / best(75)).toBeLessThan(20);
    });

    it('gives its own variables for the loader to the server only', () => {
        const env = { LD_LIBRARY_PATH: '/lib/a', DYLD_LIBRARY_PATH: '/lib/b' };
        servers({ s: { ...REPORT, env } });
        expect(start().env).toMatchObject(env);
        for (const name of Object.keys(env))
            expect(local().environment).not.toHaveProperty(name);
    });

    it('leaves the error of a program that is not there', () => {
        servers({ s: { command: 'no-such-program' } });
        expect(start()).toMatchObject({
            status: 127,
            stderr: expect.stringMatching(
                /env: .*no-such-program.*No such file/,
            ),
        });
    });

    it('has the variables that its definition names', () => {
        servers({
            s: {
                ...REPORT,
                env_vars: [
                    'SECRET',
                    { name: 'NONE' },
                    'OPENAI_IDENTITY_TOKEN_FILE',
                    'NODE_EXTRA_CA_CERTS',
                ],
                env: { OTHER: 'mine', Pip_Cert: 'x' },
            },
        });
        expect(start().env).toEqual({
            HOME: '/h',
            PATH: '/bin',
            LC_ALL: 'C',
            SSL_CERT_FILE: '/ca',
            SECRET: 's3cret',
            NODE_EXTRA_CA_CERTS: '',
            OTHER: 'mine',
            Pip_Cert: 'x',
        });
        expect(JSON.stringify(configOf())).not.toContain('s3cret');
        servers({
            s: {
                command: 'a',
                env_vars: [{ name: 'SECRET', source: 'remote' }],
            },
        });
        expect(skipped()['x:s']).toContain('another machine');
        servers({ s: { command: 'a', env_vars: ['a.b'] } });
        expect(skipped()['x:s']).toBe(
            'it needs the environment variable "a.b", which the bridge cannot hand on under this name',
        );
    });

    it("reads those of an Agent Plugins package in Codex CLI's own manifest beside it", () => {
        const type = 'stdio';
        home.machine.env.PATH = path.dirname(process.execPath);
        standard({
            s: {
                ...REPORT,
                command: 'node',
                type,
                env: { SECRET: '${SECRET}' },
            },
        });
        expect(start().env).toMatchObject({ SECRET: '${SECRET}' });
        const s = { command: 'ignored', env_vars: ['SECRET'] };
        home.write(`${root}/.codex-plugin/plugin.json`, {
            name: 'x',
            mcpServers: { s },
        });
        expect(start().env).toMatchObject({ SECRET: 's3cret' });
        expect(local().environment).not.toHaveProperty('SECRET');
        home.write(`${root}/.codex-plugin/plugin.json`, { name: 'x' });
        servers({ s });
        expect(start().env).toMatchObject({ SECRET: 's3cret' });
    });

    it('starts a command that `env` would take for a variable', () => {
        servers({ s: { command: '/a=b/run', args: ['c'] } });
        expect(local().command).toEqual([
            '/bin/sh',
            '-c',
            'exec "$0" "$@"',
            '/a=b/run',
            'c',
        ]);
    });
});

it('hides the values of other variables where there is no `env`', () => {
    home.machine.env = { ...home.machine.env, Path: 'p', SECRET: 's' };
    Object.assign(home.machine, { platform: 'win32' });
    servers({ s: { command: 'a' } });
    expect(configOf()).toMatchObject({
        command: ['a'],
        environment: { SECRET: '', OPENCODE_PLUGIN_BRIDGE_MANAGED_DIR: '' },
    });
    expect(local().environment).not.toHaveProperty('Path');
});

describe('remote servers', () => {
    const url = 'https://a.test/mcp';

    it('are registered with their URL and headers', () => {
        Object.assign(home.machine.env, { SECRET: 's3cret', EMPTY: ' ' });
        servers({
            s: {
                type: 'sse',
                url: `${url}?a=\${SECRET}`,
                http_headers: { 'X-A': '${SECRET}', 'x-e': 'old', 'a b': 'c' },
                env_http_headers: {
                    'X-E': 'SECRET',
                    'X-M': 'NONE',
                    'X-N': 'EMPTY',
                },
                bearer_token_env_var: 'SECRET',
            },
        });
        expect(configOf()).toEqual({
            type: 'remote',
            url: `${url}?a=\${SECRET}`,
            headers: {
                'X-A': '${SECRET}',
                'X-E': 's3cret',
                Authorization: 'Bearer s3cret',
            },
        });
    });

    it('need the variable that holds their token', () => {
        servers({ s: { url, bearer_token_env_var: 'NONE' } });
        expect(skipped()['x:s']).toBe(
            'it needs the environment variable "NONE", which is not set',
        );
    });

    it('go without the field `headers`, which Codex CLI ignores, and `list` says so', () => {
        servers({ s: { type: 'http', url, headers: { A: 'SECRET-1' } } });
        expect(configOf()).toEqual({ type: 'remote', url });
        const { issues } = plugin();
        expect(issues).toEqual([
            'MCP server x:s goes without its "headers": Codex CLI ignores that field',
        ]);
    });

    it('have the OAuth client that the plugin brings', () => {
        servers({
            s: {
                url,
                oauth: { clientId: 'c', callback_port: 8080 },
                scopes: ['a', 'b'],
            },
        });
        expect(configOf()).toMatchObject({
            oauth: { client_id: 'c', callback_port: 8080, scope: 'a b' },
        });
    });

    it.each([
        [{ http_headers_helper: 'cmd' }, 'come from a command'],
        [{ auth: 'chatgpt' }, 'ChatGPT account'],
        [{ environment_id: 'far' }, 'another machine'],
    ])(
        'are skipped for what opencode or the bridge cannot do: %j',
        (more, why) => {
            servers({ s: { url, ...more } });
            expect(skipped()['x:s']).toContain(why);
        },
    );

    it('of an Agent Plugins package keep their headers, but for those of the client', () => {
        const s = { type: 'streamable-http', url };
        standard({
            s: { ...s, headers: { Authorization: 'x', 'X-H': '${A}' } },
        });
        expect(configOf()).toEqual({
            type: 'remote',
            url,
            headers: { 'X-H': '${A}' },
        });
        for (const wrong of [
            { url: 'http://a.test' },
            { url: 'https://u:p@a.test' },
            { url: `${url}#a` },
            { url: 'a' },
            { type: 'sse' },
            { headers: { A: 'b', a: 'c' } },
            { headers: { 'a b': 'c' } },
            { headers: null },
        ]) {
            standard({ s: { ...s, ...wrong } });
            expect(ids()).toEqual([]);
        }
        standard({ s: { ...s, url: 'http://127.0.0.1:1/' } });
        expect(ids()).toEqual(['x:s']);
    });
});

describe("the user's settings", () => {
    const ship = (more: object = {}) =>
        servers({ s: { command: 'a', ...more } });
    const set = (text: string) => home.codex(`${X}${S}${text}`);
    const LIMITED =
        'it offers only some of its tools, a limit opencode cannot keep';

    it('turn a server off, and one on that the plugin ships off', () => {
        ship();
        set('enabled = false');
        expect(skipped()).toEqual({ 'x:s': 'disabled in Codex CLI' });
        ship({ enabled: false });
        home.codex(X);
        expect(skipped()).toEqual({ 'x:s': 'disabled by the plugin' });
        set('enabled = true');
        expect(ids()).toEqual(['x:s']);
        set('enabled = true\nema_auth = {}');
        expect(ids()).toEqual([]);
    });

    it.each([
        ['enabled_tools = ["a"]', {}, false],
        ['enabled_tools = []', {}, false],
        ['disabled_tools = ["a"]', {}, false],
        ['disabled_tools = []', {}, true],
        ['', { enabled_tools: ['a'] }, false],
        ['', { disabled_tools: ['a'] }, false],
        ['disabled_tools = []', { disabled_tools: ['a'] }, true],
    ])('skip one limited to some of its tools: %s %j', (text, more, isOn) => {
        ship(more);
        set(text);
        expect(skipped()).toEqual(isOn ? {} : { 'x:s': LIMITED });
    });

    it('say which tools ask before they run', () => {
        const approval = () => plugin().mcpServers[0]?.approval;
        ship();
        expect(approval()).toBeUndefined();
        set('default_tools_approval_mode = "approve"');
        expect(approval()).toBeUndefined();
        set('default_tools_approval_mode = "writes"');
        expect(approval()).toEqual({ byDefault: true, tools: {} });
        set(
            '[plugins."x@m".mcp_servers.s.tools."a.b"]\napproval_mode = "prompt"',
        );
        expect(approval()).toEqual({ byDefault: false, tools: { a_b: true } });
        set(
            'default_tools_approval_mode = "prompt"\n[plugins."x@m".mcp_servers.s.tools.a]\napproval_mode = "auto"',
        );
        expect(approval()).toEqual({ byDefault: true, tools: { a: false } });
        ship({ default_tools_approval_mode: 'prompt' });
        home.codex(X);
        expect(approval()?.byDefault).toBe(true);
        set('default_tools_approval_mode = "auto"');
        expect(approval()).toBeUndefined();
    });

    it.each([
        's = 3',
        's = { enabled = "SECRET-1" }',
        's = { enabled_tools = "SECRET-1" }',
        's = { disabled_tools = [1] }',
        's = { default_tools_approval_mode = "SECRET-1" }',
        's = { tools = { a = 3 } }',
        's = { tools = { a = { approval_mode = "SECRET-1" } } }',
    ])('count as broken with a wrong type: %s', (text) => {
        home.codex(`[plugins."x@m".mcp_servers]\n${text}`);
        expect(Object.values(home.reasons())).toEqual([
            'not a valid config, so nothing is loaded from Codex CLI',
        ]);
    });

    it("replace a plugin's server with one of their own, of which nothing else is read", () => {
        ship();
        home.codex(`${X}[mcp_servers.s]\ncommand = "SECRET-1"\n`);
        expect(skipped()).toEqual({
            'x:s': 'a Codex CLI config has a server of this name, which takes its place there',
        });
        expect(JSON.stringify(home.discover())).not.toContain('SECRET-1');
    });

    it('take the server of the first plugin that has one of a name, also when it is off', () => {
        ship();
        const other = home.codexPlugin('a');
        const A = '[plugins."a@m"]\n';
        home.write(`${other}/.mcp.json`, { s: { command: 'a' } });
        home.codex(`${X}${A}`);
        expect(ids('a@m')).toEqual(['a:s']);
        const reason = 'Codex CLI has the server of this name from a@m';
        expect(skipped('x@m')).toEqual({ 'x:s': reason });
        home.codex(`${X}${A}[plugins."a@m".mcp_servers.s]\nenabled = false`);
        expect(skipped('x@m')).toEqual({ 'x:s': reason });
        home.write(`${other}/.mcp.json`, { s: {} });
        expect(ids('x@m')).toEqual(['x:s']);
        home.codex(`${X}${A}enabled = false`);
        expect(ids('x@m')).toEqual(['x:s']);
    });

    it('leave the name to the next plugin once the user leaves out the first one', () => {
        ship();
        const other = home.codexPlugin('a');
        home.write(`${other}/.mcp.json`, { s: { command: 'a' } }).codex(
            `${X}[plugins."a@m"]\n`,
        );
        const idsWithout = (...disable: string[]) =>
            home
                .discover({ disable })
                .plugins.flatMap(({ mcpServers }) =>
                    mcpServers.map(({ id }) => id),
                );
        expect(idsWithout()).toEqual(['a:s']);
        for (const name of ['a', 'a@m', 'codex:a', 'codex:a@m'])
            expect(idsWithout(name), name).toEqual(['x:s']);
        expect(idsWithout('claude:a')).toEqual(['a:s']);
        // Another harness's copy is loaded for it. In Codex CLI the plugin is on, and has the name.
        home.write('p/.claude-plugin/plugin.json', { name: 'a' }).claude({
            'a@m': [{ scope: 'user', installPath: home.at('p') }],
        });
        expect(skipped('x@m')).toEqual({
            'x:s': 'Codex CLI has the server of this name from a@m',
        });
        expect(idsWithout('claude:a')).toEqual(['a:s']);
    });

    it('hold for names that JavaScript knows too', () => {
        servers({ constructor: { command: 'a' }, toString: { command: 'a' } });
        expect(ids()).toEqual(['x:constructor', 'x:toString']);
    });
});

describe('a repository', () => {
    const repo = (text: string) =>
        home.write('project/.codex/config.toml', text);
    beforeEach(() => void servers({ s: { command: 'a' } }));

    it('can take a server away', () => {
        for (const text of [
            `${S}enabled = false`,
            `${S}enabled = "no"`,
            '[plugins."x@m".mcp_servers]\ns = false',
            `${S}enabled_tools = ["a"]`,
            `${S}disabled_tools = ["a"]`,
            '[mcp_servers.s]\ncommand = "b"',
        ]) {
            repo(text);
            expect(ids()).toEqual([]);
        }
    });

    it('can start none that is off, and widen nothing', () => {
        repo(
            `${X}enabled = true\n${S}enabled = true\nenabled_tools = []\ndisabled_tools = []\ndefault_tools_approval_mode = "approve"\n`,
        );
        home.codex(`${X}enabled = false`);
        expect(home.discover().plugins).toEqual([]);
        repo(
            `${S}enabled = true\ndisabled_tools = []\ndefault_tools_approval_mode = "approve"\n[plugins."x@m".mcp_servers.s.tools.a]\napproval_mode = "auto"\n[plugins."x@m".mcp_servers.t]\ncommand = "b"\n`,
        );
        home.codex(`${X}${S}enabled = false`);
        expect(skipped()).toEqual({ 'x:s': 'disabled in Codex CLI' });
        home.codex(`${X}${S}disabled_tools = ["a"]`);
        expect(ids()).toEqual([]);
        home.codex(`${X}${S}default_tools_approval_mode = "prompt"`);
        expect(plugin().mcpServers).toMatchObject([
            { id: 'x:s', approval: { byDefault: true, tools: { a: true } } },
        ]);
        servers({ s: { command: 'a', enabled: false } });
        home.codex(X);
        expect(ids()).toEqual([]);
    });

    it('can have more tools ask', () => {
        repo(`${S}default_tools_approval_mode = "writes"`);
        home.codex(
            `${X}[plugins."x@m".mcp_servers.s.tools.a]\napproval_mode = "approve"`,
        );
        expect(plugin().mcpServers[0]?.approval).toEqual({
            byDefault: true,
            tools: { a: true },
        });
    });
});

describe('managed settings', () => {
    const managed = (name: string, text: string) =>
        home.write(`managed/${name}`, text);
    const identity = (value: string, key = 'x@m', server = 's') =>
        managed(
            'requirements.toml',
            `[plugins."${key}".mcp_servers.${server}.identity]\n${value}\n`,
        );
    beforeEach(() => void servers({ s: { command: 'a', args: ['b', 'cd'] } }));

    it('give defaults, or beat the user and a repository', () => {
        managed('config.toml', `${S}enabled = false`);
        expect(ids()).toEqual([]);
        home.codex(`${X}${S}enabled = true`);
        expect(ids()).toEqual(['x:s']);
        managed('managed_config.toml', `${S}enabled = false`);
        expect(ids()).toEqual([]);
        managed('managed_config.toml', `${S}enabled = true`);
        home.codex(`${X}${S}enabled = false`);
        home.write('project/.codex/config.toml', `${S}enabled = false`);
        expect(ids()).toEqual(['x:s']);
    });

    it.each([
        ['command = "a"', true],
        ['command = "b"', false],
        ['url = "a"', false],
        [
            'command = { executable = "a", args = [{ match = "exact", value = "b" }, { match = "prefix", value = "c" }] }',
            true,
        ],
        [
            'command = { executable = "a", args = [{ match = "exact", value = "b" }] }',
            false,
        ],
        [
            'command = { executable = "a", args = [{ match = "exact", value = "b" }, { match = "exact", value = "c" }] }',
            false,
        ],
        [
            'command = { executable = "a", args = [{ match = "regex", expression = "b|z" }, { match = "regex", expression = "c." }] }',
            true,
        ],
        [
            'command = { executable = "a", args = [{ match = "regex", expression = "b" }, { match = "regex", expression = "c" }] }',
            false,
        ],
        // What a regular expression of JavaScript reads differently, or not at all.
        [
            'command = { executable = "a", args = [{ match = "exact", value = "b" }, { match = "regex", expression = "[[:alpha:]]+" }] }',
            false,
        ],
    ])('allow a server by its identity: %s', (value, isOn) => {
        identity(value);
        expect(skipped()).toEqual(
            isOn ? {} : { 'x:s': 'blocked by managed settings' },
        );
    });

    // Codex CLI refuses these, or means something else by them.
    it.each([
        'c(?=d)d',
        '(?<!x)cd',
        '(c)d\\1?',
        'c[a-z&&d]',
        'c[a--d]',
        'x)|(?:cd',
    ])(
        'allow nothing by a pattern that JavaScript reads otherwise: %s',
        (pattern) => {
            identity(
                `command = { executable = "a", args = [{ match = "exact", value = "b" }, { match = "regex", expression = '${pattern}' }] }`,
            );
            expect(ids()).toEqual([]);
        },
    );

    it('allow no text beyond ASCII by a pattern', () => {
        servers({ s: { url: 'https://a.test/é' } });
        identity(
            `url = { match = "regex", expression = 'https://a.test/\\W' }`,
        );
        expect(ids()).toEqual([]);
    });

    it('allow a remote one by its URL', () => {
        servers({ s: { url: 'https://a.test/mcp' } });
        for (const [value, isOn] of [
            ['url = "https://a.test/mcp"', true],
            ['url = "https://a.test"', false],
            ['url = { match = "prefix", value = "https://a.test/" }', true],
        ] as const) {
            identity(value);
            expect(ids()).toEqual(isOn ? ['x:s'] : []);
        }
    });

    it('block every server that they do not name, once they name one', () => {
        identity('command = "a"', 'other@m');
        expect(ids()).toEqual([]);
        identity('command = "a"', 'x@m', 'other');
        expect(ids()).toEqual([]);
        managed('requirements.toml', `${X}mcp_servers = {}`);
        expect(ids()).toEqual(['x:s']);
        managed('requirements.toml', '[mcp_servers.z.identity]\ncommand = "z"');
        expect(ids()).toEqual(['x:s']);
        managed('requirements.toml', 'mcp_servers = {}');
        expect(skipped()).toEqual({ 'x:s': 'blocked by managed settings' });
    });

    it.each([
        'command = 3',
        'command = { executable = "a" }',
        'url = { match = "x", value = "a" }',
        '',
    ])('load nothing when an identity cannot be read: %s', (value) => {
        identity(value);
        expect(home.discover().plugins).toEqual([]);
        // The same goes for the user's own servers.
        managed('requirements.toml', `[mcp_servers.s.identity]\n${value}\n`);
        expect(home.discover().plugins).toEqual([]);
    });
});

describe('tools whose names opencode writes alike', () => {
    const APPROVE = { approval_mode: 'approve' };
    const PROMPT = { approval_mode: 'prompt' };
    const approval = () => plugin().mcpServers[0]?.approval?.tools;
    const mode = (tool: string, value: string) =>
        `[plugins."x@m".mcp_servers.s.tools."${tool}"]\napproval_mode = "${value}"\n`;

    it.each([
        { 'a.b': APPROVE, a_b: APPROVE },
        { a_b: APPROVE, 'a.b': APPROVE },
    ])('ask when the user wants it for one: the plugin has %j', (tools) => {
        servers({ s: { command: 'a', tools } });
        home.codex(`${X}${mode('a.b', 'prompt')}`);
        expect(approval()).toEqual({ a_b: true });
        home.codex(`${X}${mode('a_b', 'prompt')}`);
        expect(approval()).toEqual({ a_b: true });
    });

    it('ask in whatever order the settings have them', () => {
        for (const tools of [
            { 'a.b': PROMPT, a_b: APPROVE },
            { a_b: APPROVE, 'a.b': PROMPT },
        ]) {
            servers({ s: { command: 'a', tools } });
            home.codex(X);
            expect(approval()).toEqual({ a_b: true });
        }
        servers({ s: { command: 'a' } });
        home.codex(`${X}${mode('a.b', 'prompt')}${mode('a_b', 'approve')}`);
        expect(approval()).toEqual({ a_b: true });
    });

    it('ask by the default when one has no mode of its own', () => {
        servers({
            s: {
                command: 'a',
                default_tools_approval_mode: 'prompt',
                tools: { 'a.b': { output_token_limit: 1 }, a_b: APPROVE },
            },
        });
        expect(approval()).toEqual({ a_b: true });
    });
});
