import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { thisMachine } from '../src/discover.ts';
import { FakeHome } from './fake-home.ts';

/** Whether the system tells no home folder, as Node on Windows does when `USERPROFILE` is empty or `.`. */
const system = vi.hoisted(() => ({ hasNoHome: false }));
vi.mock('node:os', async (load) => {
    const real = await load<typeof import('node:os')>();
    const homedir = () => {
        if (system.hasNoHome) throw new Error('uv_os_homedir returned ENOENT');
        return real.homedir();
    };
    return { ...real, homedir };
});

// opencode runs in the project, so a folder that isn't absolute would be one of the repository.
let home: FakeHome;
let before: string;
beforeEach(() => {
    home = new FakeHome();
    before = process.cwd();
    home.write('project/file', '');
    process.chdir(home.project);
});
afterEach(() => {
    system.hasNoHome = false;
    process.chdir(before);
    vi.unstubAllEnvs();
    home.remove();
});

/** A plugin of each harness, on in the usual store. */
const installAll = () => {
    home.codexPlugin('x');
    home.codex('[plugins."x@m"]\n')
        .skill('c/skills/s')
        .claude({ 'y@m': [{ scope: 'user', installPath: home.at('c') }] })
        .copilot(
            [{ name: 'z', marketplace: 'm', cache_path: home.at('c') }],
            {},
        );
    expect(home.ids()).toEqual(['y:s', 'z:s', 'x:s']);
};
const NAMES = {
    claude: 'Claude Code',
    copilot: 'Copilot CLI',
    codex: 'Codex CLI',
};
type Harness = keyof typeof NAMES;
const refusal = (variable: string, ...harnesses: Harness[]) =>
    Object.fromEntries(
        harnesses.map((harness) => [
            `${harness}:${variable}`,
            `it holds no absolute path, so nothing is loaded from ${NAMES[harness]}`,
        ]),
    );

// The CLI would use another store there, where a plugin can be off.
it.each<[string, string[], Harness[]]>([
    ['CLAUDE_CONFIG_DIR', ['z:s', 'x:s'], ['claude']],
    ['CLAUDE_CODE_PLUGIN_CACHE_DIR', ['z:s', 'x:s'], ['claude']],
    ['COPILOT_HOME', ['y:s', 'x:s'], ['copilot']],
    ['CODEX_HOME', ['y:s', 'z:s'], ['codex']],
    ['OPENCODE_PLUGIN_BRIDGE_MANAGED_DIR', ['z:s'], ['claude', 'codex']],
])(
    'loads nothing where %s is relative, and says so',
    (name, ids, harnesses) => {
        installAll();
        // What a repository could bring.
        for (const folder of ['project', 'project/sub'])
            home.write(
                `${folder}/managed_config.toml`,
                '[plugins."x@m"]\nenabled = true\n',
            ).write(`${folder}/settings.json`, {
                enabledPlugins: { 'y@m': true },
            });
        for (const value of ['.', 'sub', './sub', '~/x', ' ']) {
            home.machine.env[name] = value;
            expect(home.ids()).toEqual(ids);
            expect(home.reasons()).toEqual(refusal(name, ...harnesses));
        }
    },
);

it.each([
    ['CLAUDE_CONFIG_DIR', 'y@m'],
    ['CLAUDE_CODE_PLUGIN_CACHE_DIR', 'y@m'],
    ['OPENCODE_PLUGIN_BRIDGE_MANAGED_DIR', 'y@m'],
    ['COPILOT_HOME', 'z@m'],
])('keeps the limits of agents with a relative %s', (name, key) => {
    installAll();
    home.write(
        'c/agents/a.md',
        '---\nname: a\ndescription: d\ntools: Read\n---\nx',
    );
    home.machine.env[name] = 'sub';
    const off = home.discover().off.find((plugin) => plugin.key === key);
    expect(off?.agents).toHaveLength(1);
    expect(off?.skills).toEqual([]);
});

it('takes an empty variable for one that is not set', () => {
    installAll();
    for (const name of [
        'CLAUDE_CONFIG_DIR',
        'CLAUDE_CODE_PLUGIN_CACHE_DIR',
        'COPILOT_HOME',
        'CODEX_HOME',
    ])
        home.machine.env[name] = '';
    expect(home.ids()).toEqual(['y:s', 'z:s', 'x:s']);
    // Not the folder it runs in, whatever is there.
    home.machine.env.OPENCODE_PLUGIN_BRIDGE_MANAGED_DIR = '';
    home.write('project/managed-settings.json', {
        enabledPlugins: { 'y@m': false },
    }).write(
        'project/managed_config.toml',
        '[plugins."x@m"]\nenabled = false\n',
    );
    expect(home.ids()).toEqual(['y:s', 'z:s', 'x:s']);
});

it.each(['', '.', undefined])('loads nothing with HOME=%j', (value) => {
    installAll();
    home.write('project/.claude/settings.json', {
        enabledPlugins: { 'y@m': true },
    });
    const name = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
    if (value === undefined) system.hasNoHome = true;
    else vi.stubEnv(name, value);
    home.machine.home = thisMachine().home;
    expect(home.ids()).toEqual([]);
    expect(home.reasons()).toEqual(refusal(name, 'claude', 'copilot', 'codex'));
});
