import { spawnSync } from 'node:child_process';
import {
    chmodSync,
    existsSync,
    mkdirSync,
    readFileSync,
    rmdirSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { baselineOf } from '../src/codex-trust.ts';
import { contentHash } from '../src/codex-content.ts';
import { HASHES } from './codex-hashes.ts';
import { FakeHome } from './fake-home.ts';

const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const NAME = 'opencode-plugin-bridge';
let home: FakeHome;

beforeEach(() => {
    home = new FakeHome();
    home.write('project/.git/HEAD', '');
    fakeOpencode();
});
afterEach(() => home.remove());

/** Records what it is run with. The real one is in `e2e/npm.e2e.ts`. */
function fakeOpencode(version = 'opencode v2.6.7', add = 'echo added'): void {
    home.write(
        'bin/opencode',
        `#!/bin/sh
if [ "$1" = --version ]; then echo "${version}"; exit; fi
echo "$OPENCODE_CONFIG_DIR|$*" >> "${home.at('calls')}"
${add}
`,
    );
    chmodSync(home.at('bin/opencode'), 0o755);
}

const calls = () =>
    existsSync(home.at('calls'))
        ? readFileSync(home.at('calls'), 'utf8').trim().split('\n')
        : [];

function cli(args: string[], cwd = home.project, PATH = home.at('bin')) {
    const { status, stdout, stderr } = spawnSync(
        process.execPath,
        [CLI, ...args],
        {
            cwd,
            encoding: 'utf8',
            env: {
                SystemRoot: process.env.SystemRoot,
                HOME: home.machine.home,
                USERPROFILE: home.machine.home,
                PATH,
            },
        },
    );
    return { status, stdout, stderr };
}

describe('arguments', () => {
    it.each([
        ['an unknown command', ['nope']],
        ['an unknown flag', ['list', '--nope']],
        ['a second folder', ['list', '.', '.']],
        ['no place, and nobody to ask', ['install']],
        ['two places', ['install', '--global', '--project']],
        ['a folder for every project', ['install', '--global', '.']],
    ])('refuses %s', (_what, args) => {
        const { status, stdout, stderr } = cli(args);
        expect(status).toBe(2);
        expect(stdout).toBe('');
        expect(stderr).toContain(NAME);
        expect(calls()).toEqual([]);
    });

    it.each([[[]], [['--help']], [['-h']]])('shows the help for %j', (args) => {
        const { status, stdout } = cli(args);
        expect(status).toBe(0);
        expect(stdout).toContain('install');
        expect(stdout).toContain('list');
    });

    it('lists as JSON', () => {
        const { status, stdout } = cli(['list', '--json']);
        expect(status).toBe(0);
        expect(JSON.parse(stdout)).toEqual({
            plugins: [],
            skipped: [],
            guards: [],
            limited: [],
        });
    });
});

it('prints no control character of a plugin or a repository', () => {
    const key = 'x\u001b[2J\u009b1m\r\n+ fake@m (claude)\u202e@m';
    const on = { [key]: true };
    home.write('project/.claude/settings.json', { enabledPlugins: on })
        .write('project/.github/copilot/settings.json', { enabledPlugins: on })
        .write(
            'project/.codex/config.toml',
            `[plugins.${JSON.stringify(key)}]\nenabled = true\n`,
        );
    const { stdout } = cli(['list']);
    expect(stdout.trim().split('\n')).toHaveLength(3);
    expect(stdout).toContain('x\\u001b[2J\\u009b1m\\u000d\\u000a+ fake');
    const json = cli(['list', '--json']).stdout;
    for (const text of [stdout, json])
        expect(text).not.toMatch(/[^\P{Cc}\n]|\u202e/u);
    const { skipped } = JSON.parse(json) as { skipped: { key: string }[] };
    expect(skipped.map((item) => item.key)).toEqual([key, key, key]);

    home.write('project/opencode.json', {
        plugins: [{ package: NAME, options: { 'x\u001b[2J\nfake': true } }],
    });
    expect(cli(['list']).stderr).toContain('x\\u001b[2J\\u000afake');
});

it.skipIf(process.platform === 'win32')(
    'keeps the lines of an error of opencode, without control characters',
    () => {
        fakeOpencode(
            'opencode v2.6.7',
            'printf "one\\ntwo \\033[2J\\n" >&2; exit 1',
        );
        const { status, stderr } = cli(['install', '--global']);
        expect(status).toBe(1);
        expect(stderr).toMatch(/failed: one\ntwo \\u001b\[2J\n/);
    },
);

// The fake opencode is a shell script.
describe.skipIf(process.platform === 'win32')('install', () => {
    const ADD = `plugin add ${NAME}`;

    it("adds to the user's own config", () => {
        const { status, stdout } = cli(['install', '--global']);
        expect(status).toBe(0);
        expect(stdout).toContain('added');
        expect(calls()).toEqual([`|${ADD}`]);
    });

    it('adds to the root of the project, from any folder in it', () => {
        home.write('project/sub/file', '');
        const folder = path.join(home.project, '.opencode');
        cli(['install', '-p'], home.at('project/sub'));
        cli(['install', home.at('project/sub')], home.root);
        expect(calls()).toEqual([`${folder}|${ADD}`, `${folder}|${ADD}`]);
    });

    it.each([
        ['--global', 'home/.config/opencode/opencode.json'],
        ['--global', 'home/.config/opencode/opencode.jsonc'],
        ['--project', 'project/opencode.json'],
        ['--project', 'project/.opencode/opencode.jsonc'],
    ])('leaves an entry as it is: %s, %s', (flag, file) => {
        // opencode would drop the version.
        home.write(file, { plugins: [{ package: `${NAME}@0.1.0` }] });
        const { status, stdout } = cli(['install', flag]);
        expect(status).toBe(0);
        expect(stdout).toContain(home.at(file));
        expect(calls()).toEqual([]);
    });

    it("warns when the project's entry hides the user's options", () => {
        const file = 'home/.config/opencode/opencode.json';
        const text = 'will not count in this project';
        home.write(file, { plugins: [NAME] });
        expect(cli(['install', '-p']).stdout).not.toContain(text);
        home.write(file, {
            plugins: [{ package: NAME, options: { disable: ['x'] } }],
        });
        expect(cli(['install', '-p']).stdout).toContain(text);
        expect(calls()).toHaveLength(2);
    });

    it.each([
        ['the folder', 'project/.opencode', 'home/.claude'],
        [
            'the file',
            'project/.opencode/opencode.json',
            'home/.claude/settings.json',
        ],
        [
            'a file that is not there',
            'project/.opencode/opencode.jsonc',
            'home/new.json',
        ],
    ])('refuses a link out of the project: %s', (_what, link, target) => {
        home.write('home/.claude/settings.json', {});
        if (link !== 'project/.opencode') home.write(`${link}.keep`, '');
        symlinkSync(home.at(target), home.at(link));
        const { status, stderr } = cli(['install', '--project']);
        expect(status).toBe(1);
        expect(stderr).toContain('leads out of the project');
        expect(calls()).toEqual([]);
    });

    it('refuses opencode 1', () => {
        fakeOpencode('1.4.0');
        const { status, stderr } = cli(['install', '--global']);
        expect(status).toBe(1);
        expect(stderr).toContain('needs opencode 2');
        expect(calls()).toEqual([]);
    });

    it('says that opencode is missing', () => {
        const { status, stderr } = cli(
            ['install', '--global'],
            home.project,
            home.at('nothing'),
        );
        expect(status).toBe(1);
        expect(stderr).toContain('not on your PATH');
    });

    it('says why opencode failed, without its stack', () => {
        fakeOpencode(
            undefined,
            `printf 'Error: no such package\\n    at x (y.js:1)\\n' >&2; exit 1`,
        );
        const { status, stderr } = cli(['install', '--global']);
        expect(status).toBe(1);
        expect(stderr).toContain('failed: Error: no such package');
        expect(stderr).not.toContain('y.js');
    });
});

describe('the hooks of Codex CLI', () => {
    /** One of each kind, with hashes that the real CLI gave (test/codex-hashes.ts). */
    const command = '{"hooks":[{"type":"command","command":"echo"}]}';
    const tool = '{"hooks":[{"type":"mcp_tool","server":"srv","tool":"echo"}]}';
    let root: string;
    beforeEach(() => {
        root = home.codexPlugin('x');
        home.write(
            `${root}/hooks/hooks.json`,
            `{"hooks":{"PreToolUse":[${command}],"PostCompact":[{"matcher":"manual",${tool.slice(1)}],"Stop":[{"matcher":"ignored",${command.slice(1)}]}}`,
        );
    });
    const approve = async () => {
        const content = await contentHash(home.at(root));
        const approved = (key: string, hash = HASHES[key]) =>
            `[hooks.state."x@m:hooks/hooks.json:${key}"]\ntrusted_hash = "${hash}"\ntrusted_content_hash = "${content}"\n`;
        home.codex(
            `[plugins."x@m"]\n${approved('pre_tool_use:0:0')}${approved('post_compact:0:0')}`,
        );
    };
    const AGAIN =
        'the plugin has changed since you approved it, so it counts as a hook that fails. Approve it again in Codex CLI, with /hooks';

    it('names those that run, and those that are not approved', async () => {
        await approve();
        const { stdout } = cli(['list']);
        expect(stdout).toContain('0 MCP servers, 2 hooks\n');
        expect(stdout).toContain(
            'hooks on PreToolUse, PostCompact (mcp_tool)\n',
        );
        expect(stdout).toContain(
            '- hook Stop: not approved. Approve it in Codex CLI, with /hooks\n',
        );
        expect(stdout).toContain(
            '! the PostCompact (mcp_tool) hook cannot run: MCP server "srv": no Codex CLI plugin that is on has such a server\n',
        );
    });

    it('tells which count as failed since the plugin has changed', async () => {
        await approve();
        home.write(`${root}/new`, 'x');
        const { stdout } = cli(['list']);
        expect(stdout).toContain('0 hooks\n');
        expect(stdout).not.toContain('hooks on');
        expect(stdout).toContain(`! hook PreToolUse: ${AGAIN}\n`);
        expect(stdout).toContain(`! hook PostCompact (mcp_tool): ${AGAIN}\n`);
        const [plugin] = JSON.parse(cli(['list', '--json']).stdout).plugins;
        expect(plugin.hooks).toEqual([
            { event: 'PreToolUse', type: 'command', failing: AGAIN },
            { event: 'PostCompact', type: 'mcp_tool', failing: AGAIN },
        ]);
    });

    it('tells when a file of Codex CLI for an approval is of no use', async () => {
        await approve();
        const config = home.at('home/.codex/config.toml');
        const baseline = baselineOf(config, 'x@m');
        const text = readFileSync(config, 'utf8');
        const old = text.replace(/^trusted_content_hash.*\n/gm, '');
        home.codex(old);
        mkdirSync(baseline, { recursive: true });
        expect(cli(['list']).stdout).toContain(
            `! hook PreToolUse: it counts as a hook that fails: Codex CLI's record of the approval cannot be read: ${baseline}\n`,
        );
        rmdirSync(baseline);
        writeFileSync(baseline, '');
        expect(cli(['list']).stdout).toContain(
            "! hook PreToolUse: Codex CLI's record of the approval holds no hash of the plugin's files, so it counts as a hook that fails. Approve it again in Codex CLI, with /hooks\n",
        );
    });

    it('knows that a hook of Claude Code can call a server of Codex CLI', () => {
        home.write(`${root}/.mcp.json`, {
            mcpServers: { srv: { command: 'x' } },
        }).codex('[plugins."x@m"]\n');
        const hook = (server: string) => ({
            hooks: [{ type: 'mcp_tool', server, tool: 'echo' }],
        });
        home.write('store/c/hooks/hooks.json', {
            hooks: { PreToolUse: [hook('x:srv'), hook('x:nope')] },
        }).claude(
            { 'c@m': [{ scope: 'user', installPath: home.at('store/c') }] },
            { 'c@m': true },
        );
        const { stdout } = cli(['list']);
        expect(stdout).toContain('c@m (claude)');
        expect(stdout).toContain('MCP server "x:nope": it is not in your');
        expect(stdout).not.toContain('"x:srv"');
    });
});
