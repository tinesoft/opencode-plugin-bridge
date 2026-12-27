import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
