import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { thisMachine } from '../src/discover.ts';
import { FakeHome } from './fake-home.ts';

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
    process.chdir(before);
    vi.unstubAllEnvs();
    home.remove();
});

it.each(['', '.', 'sub', './sub'])(
    'takes no managed settings from the project: %j',
    (value) => {
        home.machine.env.OPENCODE_PLUGIN_BRIDGE_MANAGED_DIR = value;
        home.codexPlugin('x');
        home.codex('[plugins."x@m"]\nenabled = false\n')
            .skill('c/skills/s')
            .claude({ 'y@m': [{ scope: 'user', installPath: home.at('c') }] });
        for (const folder of ['project', 'project/sub'])
            home.write(
                `${folder}/managed_config.toml`,
                '[plugins."x@m"]\nenabled = true\n',
            ).write(`${folder}/managed-settings.json`, {
                enabledPlugins: { 'y@m': false },
            });
        expect(home.reasons()['codex:x@m']).toBe('disabled in Codex CLI');
        expect(home.ids()).toEqual(['y:s']);
    },
);

it.each(['.', 'sub'])('takes no store from the project: %j', (value) => {
    for (const name of [
        'CLAUDE_CONFIG_DIR',
        'CLAUDE_CODE_PLUGIN_CACHE_DIR',
        'COPILOT_HOME',
        'CODEX_HOME',
    ])
        home.machine.env[name] = value;
    const { watched } = home.discover();
    expect(
        watched.filter((file) => file.startsWith(home.at('home'))).length,
    ).toBeGreaterThan(3);
    expect(
        watched.filter(
            (file) => !file.startsWith('/') && !/^[A-Z]:/.test(file),
        ),
    ).toEqual([]);
});

it.each(['', '.'])('takes no home from the project: HOME=%j', (value) => {
    vi.stubEnv('HOME', value);
    vi.stubEnv('USERPROFILE', value);
    expect(thisMachine().home).toMatch(/^(?:\/|[A-Z]:)/);
});
