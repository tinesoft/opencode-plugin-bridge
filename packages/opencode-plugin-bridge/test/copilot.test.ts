import { createHash } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { discover } from '../src/discover.ts';
import { DEFAULTS } from '../src/options.ts';
import { FakeHome } from './fake-home.ts';

let home: FakeHome;
beforeEach(() => void (home = new FakeHome()));
afterEach(() => home.remove());

const installed = (name = 'x', folder = 'p', marketplace = 'm') => ({
    name,
    marketplace,
    cache_path: home.at(folder),
    enabled: true,
});

it('names skills by their name field, at any depth, and commands without subfolders', () => {
    home.skill('p/skills/folder', 'name: given\ndescription: d')
        .skill('p/skills/group/deep')
        .write('p/commands/say.md', 'hi')
        .write('p/commands/sub/two.md', 'hi')
        .copilot([installed()], {});
    expect(home.ids()).toEqual(['x:given', 'x:deep', 'x:say']);
});

it('lets the first manifest replace the default skills folder', () => {
    home.skill('p/skills/a')
        .skill('p/extra/b')
        .write('p/.plugin/plugin.json', { name: 'x', skills: './extra' })
        .write('p/.claude-plugin/plugin.json', { name: 'other' })
        .copilot([installed()], {});
    expect(home.ids()).toEqual(['x:b']);
});

it('follows the Agent Plugins standard when a root manifest declares it', () => {
    home.skill('p/skills/good', 'name: good\ndescription: d')
        .skill('p/skills/bad', 'name: other\ndescription: d')
        .write('p/com.github.copilot/commands/go.md', 'hi')
        .write('p/plugin.json', {
            $schema:
                'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
            name: 'std',
        })
        .copilot([installed()], {});
    expect(home.ids()).toEqual(['std:good', 'std:go']);
    expect(home.discover().plugins[0]?.issues).toHaveLength(1);
});

it('reads a plugin of a local marketplace in place', () => {
    home.write('m/.github/plugin/marketplace.json', {
        metadata: { pluginRoot: './plugins' },
        plugins: [{ name: 'x', source: 'x' }],
    })
        .skill('m/plugins/x/skills/live')
        .copilot([], {
            enabledPlugins: { 'x@local': true, 'gone@local': true },
            extraKnownMarketplaces: {
                local: { source: { source: 'directory', path: home.at('m') } },
            },
        });
    expect(home.ids()).toEqual(['x:live']);
    expect(home.reasons()).toEqual({
        'copilot:gone@local': 'enabled but not installed',
    });
});

it('loads direct installs, and respects off switches of the user and the repository', () => {
    home.skill('p/skills/s').copilot(
        [installed('direct', 'p', ''), installed('off'), installed('repo')],
        { enabledPlugins: { 'off@m': false } },
    );
    home.write('project/.github/copilot/settings.json', {
        enabledPlugins: { 'repo@m': false, 'evil@m': true },
    });
    expect(home.ids()).toEqual(['direct:s']);
    expect(Object.keys(home.reasons())).toEqual([
        'copilot:off@m',
        'copilot:repo@m',
        'copilot:evil@m',
    ]);
});

it("does not let a subfolder undo a repository's off switch", () => {
    home.skill('p/skills/s')
        .copilot([installed()], {})
        .write('project/.claude/settings.json', {
            enabledPlugins: { 'x@m': false },
        })
        .write('project/sub/.github/copilot/settings.local.json', {
            enabledPlugins: { 'x@m': true },
        });
    expect(
        discover([home.project, home.at('project/sub')], DEFAULTS, home.machine)
            .plugins,
    ).toEqual([]);
});

it('says why a plugin that only the repository enables is left out', () => {
    home.write('project/.github/copilot/settings.json', {
        enabledPlugins: { 'x@m': true, 'off@m': true },
    })
        .write('project/.github/copilot/settings.local.json', {
            enabledPlugins: { 'off@m': false },
        })
        // Copilot CLI reads this one too, but it is Claude Code's to explain.
        .write('project/.claude/settings.json', {
            enabledPlugins: { 'theirs@m': true },
        });
    expect(home.ids()).toEqual([]);
    expect(home.reasons()).toEqual({
        'claude:theirs@m':
            'enabled by this repository but not installed by you',
        'copilot:x@m': 'enabled by this repository but not installed by you',
    });
});

it('keeps the Claude Code copy of a plugin installed in both, unless Claude Code is off', () => {
    home.skill('c/skills/from-claude')
        .skill('p/skills/from-copilot')
        .claude({ 'x@m': [{ scope: 'user', installPath: home.at('c') }] })
        .copilot([installed()], {});
    expect(home.ids()).toEqual(['x:from-claude']);
    expect(home.reasons()).toEqual({
        'copilot:x@m': 'already loaded from Claude Code',
    });
    expect(home.ids({ claude: false })).toEqual(['x:from-copilot']);
    expect(home.ids({ disable: ['claude:x'] })).toEqual(['x:from-copilot']);
    expect(home.ids({ disable: ['x@m'] })).toEqual([]);
    expect(home.ids({ skills: false })).toEqual([]);
});

it("knows each plugin's data directory, by marketplace or by a direct install's source", () => {
    const source = { source: 'local', path: '/src/direct' };
    home.skill('p/skills/s')
        .skill('m/live/skills/s')
        .write('m/marketplace.json', {
            plugins: [{ name: 'live', source: './live' }],
        })
        .copilot(
            [
                installed('copied', 'p', 'my.market'),
                { ...installed('direct', 'p', ''), source },
            ],
            {
                enabledPlugins: { 'live@local': true },
                extraKnownMarketplaces: {
                    local: {
                        source: { source: 'directory', path: home.at('m') },
                    },
                },
            },
        );
    const data = (...parts: string[]) =>
        home.at('home/.copilot/plugin-data', ...parts);
    expect(
        Object.fromEntries(
            home.discover().plugins.map(({ name, dataDir }) => [name, dataDir]),
        ),
    ).toEqual({
        copied: data('my.market', 'copied'),
        direct: data(
            '_direct',
            createHash('sha256').update(JSON.stringify(source)).digest('hex'),
        ),
        live: data('local', 'live'),
    });
});

it.each([
    ['.claude/settings.json', '.claude/settings.local.json'],
    ['.claude/settings.local.json', '.github/copilot/settings.json'],
    ['.github/copilot/settings.json', '.github/copilot/settings.local.json'],
])(
    'lets a repository turn a plugin off in %s, unless %s says otherwise',
    (file, later) => {
        home.skill('p/skills/s').copilot([installed()], {});
        home.write(`project/${file}`, { enabledPlugins: { 'x@m': false } });
        expect(home.reasons()).toMatchObject({
            'copilot:x@m': 'disabled in Copilot CLI',
        });
        home.write(`project/${later}`, { enabledPlugins: { 'x@m': true } });
        expect(home.ids()).toEqual(['x:s']);
        home.copilot([installed()], { enabledPlugins: { 'x@m': false } });
        expect(home.ids()).toEqual([]);
    },
);
