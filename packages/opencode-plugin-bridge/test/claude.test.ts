import { rmSync, symlinkSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { discover } from '../src/discover.ts';
import { DEFAULTS } from '../src/options.ts';
import { FakeHome } from './fake-home.ts';

let home: FakeHome;
beforeEach(() => void (home = new FakeHome()));
afterEach(() => home.remove());

const user = (folder: string) => ({
    scope: 'user',
    installPath: home.at(folder),
});

describe('names and components', () => {
    it('names skills after their folder and adds manifest paths to the default folder', () => {
        home.skill('p/skills/folder', 'name: other\ndescription: d')
            .skill('p/extra/more')
            .skill('p/skills/group/too-deep')
            .write('p/.claude-plugin/plugin.json', {
                name: 'demo',
                skills: ['./extra/'],
            })
            .claude({ 'entry@m': [user('p')] }, { 'entry@m': true });
        expect(home.ids()).toEqual(['demo:folder', 'demo:more']);
    });

    it('loads only the skills an entry lists when the plugin is the marketplace root', () => {
        const entryDeclarations = {
            skills: ['./skills/a'],
            strict: false,
            relativeSource: './',
        };
        home.skill('p/skills/a')
            .skill('p/skills/b')
            .claude(
                { 'docs@m': [{ ...user('p'), entryDeclarations }] },
                { 'docs@m': true },
            );
        expect(home.ids()).toEqual(['docs:a']);
    });

    it('names nested commands with their folder, and lets the manifest replace the default', () => {
        home.write('p/commands/say.md', 'hi').write(
            'p/commands/sub/two.md',
            'hi',
        );
        home.claude({ 'c@m': [user('p')] });
        expect(home.ids()).toEqual(['c:say', 'c:sub:two']);
        home.write('p/.claude-plugin/plugin.json', {
            name: 'c',
            commands: {
                about: { content: 'About' },
                tell: { source: './commands/say.md' },
            },
        });
        expect(home.ids()).toEqual(['c:about', 'c:tell']);
    });

    it('loads a plugin that is a single skill', () => {
        home.skill('cache/1.0.0', 'description: d').claude({
            'solo@m': [user('cache/1.0.0')],
        });
        expect(home.ids()).toEqual(['solo:solo']);
    });

    it('keeps who may start a skill, and reads frontmatter YAML rejects', () => {
        home.skill(
            'p/skills/a',
            'description: Use when: always\ndisable-model-invocation: true',
        )
            .skill('p/skills/b', 'user-invocable: false')
            .claude({ 'x@m': [user('p')] });
        expect(home.discover().plugins[0]?.skills).toMatchObject([
            {
                description: 'Use when: always',
                modelInvocable: false,
                userInvocable: true,
            },
            { modelInvocable: true, userInvocable: false },
        ]);
    });

    it('refuses paths that lead outside the plugin', () => {
        home.skill('outside/secret')
            .skill('p/skills/ok')
            .write('p/.claude-plugin/plugin.json', {
                name: 'x',
                skills: ['../outside'],
            })
            .claude({ 'x@m': [user('p')] });
        symlinkSync(
            home.at('outside/secret'),
            home.at('p/skills/link'),
            'junction',
        );
        expect(home.ids()).toEqual(['x:ok']);
        expect(home.discover().plugins[0]?.issues).toHaveLength(2);
    });

    it('reports the parts it does not carry over', () => {
        home.write('p/.lsp.json', {})
            .write('p/.mcp.json', {})
            .write('p/agents/a.md', '');
        home.claude({ 'x@m': [user('p')] });
        expect(home.discover().plugins[0]?.notCarriedOver).toEqual([
            'LSP servers',
        ]);
    });
});

it('reads saved options over defaults, and never a sensitive one', () => {
    home.write('p/.claude-plugin/plugin.json', {
        name: 'x',
        userConfig: {
            url: {},
            tone: { default: 'warm' },
            token: { sensitive: true },
        },
    })
        .claude({ 'x@m': [user('p')] })
        .write('home/.claude/settings.json', {
            enabledPlugins: { 'x@m': true },
            pluginConfigs: {
                'x@m': { options: { url: 'https://a', token: 'secret' } },
            },
        });
    expect(home.discover().plugins[0]?.userConfig).toEqual({
        url: 'https://a',
        tone: 'warm',
    });
});

describe('what is enabled', () => {
    beforeEach(() => void home.skill('p/skills/s'));

    it('leaves out a plugin disabled by the user', () => {
        home.claude({ 'x@m': [user('p')] }, { 'x@m': false });
        expect(home.reasons()).toEqual({
            'claude:x@m': 'disabled in Claude Code',
        });
    });

    it.each([{}, { enabledPlugins: {} }])(
        'leaves out an installed plugin the settings do not mention: %j',
        (settings) => {
            home.claude({ 'x@m': [user('p')] })
                .write('p/.claude-plugin/plugin.json', { defaultEnabled: true })
                .write('home/.claude/settings.json', settings);
            expect(home.reasons()).toEqual({
                'claude:x@m': 'not enabled in Claude Code',
            });
        },
    );

    it.each(['home/.claude/settings.json', 'managed/managed-settings.json'])(
        'loads nothing while %s is broken, and says so',
        (file) => {
            home.claude({ 'x@m': [user('p')] }).write(
                file,
                '{ "enabledPlugins": { "x@m": true',
            );
            expect(home.ids()).toEqual([]);
            expect(home.reasons()).toEqual({
                [`claude:${home.at(file)}`]:
                    'not valid JSON, so nothing is loaded from Claude Code',
            });
        },
    );

    it('survives a repository that breaks the JSON parser', () => {
        home.claude({ 'x@m': [user('p')] }).write(
            'project/.claude/settings.json',
            '['.repeat(300_000),
        );
        expect(home.ids()).toEqual(['x:s']);
    });

    it('survives a file that links to itself', () => {
        home.claude({ 'x@m': [user('p')] });
        symlinkSync(home.at('p/.mcp.json'), home.at('p/.mcp.json'));
        expect(home.ids()).toEqual(['x:s']);
    });

    it('lets a repository turn a plugin off', () => {
        home.claude({ 'x@m': [user('p')] }, { 'x@m': true }).write(
            'project/.claude/settings.json',
            {
                enabledPlugins: { 'x@m': false },
            },
        );
        expect(home.ids()).toEqual([]);
    });

    it('does not let a repository turn a plugin on', () => {
        home.write('project/.claude/settings.json', {
            enabledPlugins: { 'x@m': true, 'evil@m': true },
        }).write('project/.claude/settings.local.json', {
            enabledPlugins: { 'x@m': true },
        });
        home.claude({ 'x@m': [user('p')] }, { 'x@m': false });
        expect(home.reasons()).toEqual({
            'claude:evil@m':
                'enabled by this repository but not installed by you',
            'claude:x@m': 'disabled in Claude Code',
        });
    });

    it('does not let a repository enable a plugin of a local marketplace', () => {
        home.write('m/.claude-plugin/marketplace.json', {
            plugins: [{ name: 'x', source: './x' }],
        })
            .skill('m/x/skills/s')
            .write('home/.claude/plugins/known_marketplaces.json', {
                m: {
                    source: { source: 'directory' },
                    installLocation: home.at('m'),
                },
            })
            .write('project/.claude/settings.json', {
                enabledPlugins: { 'x@m': true },
            });
        expect(home.ids()).toEqual([]);
        home.write('home/.claude/settings.json', {
            enabledPlugins: { 'x@m': true },
        });
        expect(home.ids()).toEqual(['x:s']);
    });

    it('uses a plugin installed for this project, and not one installed for another', () => {
        const installed = (projectPath: string) => ({
            ...user('p'),
            scope: 'project',
            projectPath,
        });
        home.write('project/.claude/settings.json', {
            enabledPlugins: { 'x@m': true },
        });
        home.claude({ 'x@m': [installed(home.project)] });
        expect(home.ids()).toEqual(['x:s']);
        home.claude({ 'x@m': [installed(home.at('other'))] });
        expect(home.reasons()).toEqual({
            'claude:x@m': 'installed for another project only',
        });
    });

    const local = (projectPath: string) => ({
        ...user('p'),
        scope: 'local',
        projectPath,
    });

    it('uses a plugin installed for this project alone, by its local settings', () => {
        home.claude({ 'x@m': [local(home.project)] }, {});
        expect(home.reasons()).toEqual({
            'claude:x@m': 'not enabled in Claude Code',
        });
        home.write('project/.claude/settings.local.json', {
            enabledPlugins: { 'x@m': true },
        });
        expect(home.ids()).toEqual(['x:s']);
        home.claude({ 'x@m': [local(home.at('other'))] }, {});
        expect(home.reasons()).toEqual({
            'claude:x@m': 'installed for another project only',
        });
    });

    it('keeps a disabled plugin off when Claude Code recorded a repository that enables it', () => {
        home.write('project/.claude/settings.local.json', {
            enabledPlugins: { 'x@m': true },
        });
        // Claude Code adds the second record by itself when it runs in the project.
        home.claude(
            { 'x@m': [user('p'), local(home.project)] },
            { 'x@m': false },
        );
        expect(home.reasons()).toEqual({
            'claude:x@m': 'disabled in Claude Code',
        });
        // Nor does this one count, which it adds for a repository's shared settings.
        home.claude(
            {
                'x@m': [
                    local(home.project),
                    { ...local(home.project), scope: 'project' },
                ],
            },
            { 'x@m': false },
        );
        expect(home.reasons()).toEqual({
            'claude:x@m': 'disabled in Claude Code',
        });
    });

    it.each(['settings.json', 'settings.local.json'])(
        "does not let a subfolder's %s undo an off switch at the root",
        (name) => {
            const set = (folder: string, on: boolean) =>
                home.write(`${folder}/.claude/${name}`, {
                    enabledPlugins: { 'x@m': on },
                });
            home.claude({ 'x@m': [user('p')] });
            const ids = () =>
                discover(
                    [home.project, home.at('project/sub')],
                    DEFAULTS,
                    home.machine,
                ).plugins.map(({ key }) => key);
            set('project', false);
            set('project/sub', true);
            expect(ids()).toEqual([]);
            set('project', true);
            expect(ids()).toEqual(['x@m']);
            set('project/sub', false);
            expect(ids()).toEqual([]);
        },
    );

    it('ignores a huge settings file of a repository', () => {
        home.claude({ 'x@m': [user('p')] }).write(
            'project/.claude/settings.json',
            { enabledPlugins: { 'x@m': false }, pad: 'x'.repeat(2_000_000) },
        );
        expect(home.ids()).toEqual(['x:s']);
    });

    describe('in a worktree', () => {
        const link = (back: string, common = '../..') =>
            home
                .write(
                    'project/.git',
                    `gitdir: ${home.at('main/.git/worktrees/w')}\n`,
                )
                .write('main/.git/worktrees/w/gitdir', `${back}\n`)
                .write('main/.git/worktrees/w/commondir', `${common}\n`);

        beforeEach(() => {
            home.claude(
                {
                    'x@m': [{ ...local(home.at('main')), scope: 'project' }],
                    'y@m': [local(home.at('main'))],
                },
                {},
            )
                .write('project/.claude/settings.json', {
                    enabledPlugins: { 'x@m': true },
                })
                .write('main/.claude/settings.local.json', {
                    enabledPlugins: { 'y@m': true },
                });
        });
        const keys = () => home.discover().plugins.map(({ key }) => key);

        it("uses the main checkout's plugins and local settings", () => {
            link(home.at('project/.git'));
            expect(keys()).toEqual(['x@m', 'y@m']);
            // Claude Code reads the worktree's own local settings too. The main checkout's win.
            home.write('project/.claude/settings.local.json', {
                enabledPlugins: { 'x@m': false, 'y@m': false },
            });
            expect(keys()).toEqual(['y@m']);
            home.write('main/.claude/settings.local.json', {
                enabledPlugins: { 'x@m': false },
            });
            expect(keys()).toEqual([]);
        });

        it('survives a folder it cannot look into', () => {
            const folder = home.at('x'.repeat(5000));
            expect(discover([folder], DEFAULTS, home.machine).plugins).toEqual(
                [],
            );
        });

        it('does not believe a folder that only claims to be one', () => {
            link(home.at('elsewhere/.git'));
            expect(keys()).toEqual([]);
            // Its own files, with a way back, that name another repository.
            home.write('project/.git', 'gitdir: fake')
                .write('project/fake/gitdir', home.at('project/.git'))
                .write('project/fake/commondir', home.at('main/.git'));
            expect(keys()).toEqual([]);
            // A link to the .git file of a real worktree.
            link(home.at('real/.git'));
            home.write(
                'real/.git',
                `gitdir: ${home.at('main/.git/worktrees/w')}\n`,
            );
            rmSync(home.at('project/.git'));
            symlinkSync(home.at('real/.git'), home.at('project/.git'));
            expect(keys()).toEqual([]);
        });
    });

    it('follows managed settings over everything else', () => {
        home.claude(
            { 'x@m': [user('p')], 'y@m': [user('p')] },
            { 'x@m': true, 'y@m': false },
        );
        home.write('managed/managed-settings.json', {
            enabledPlugins: { 'x@m': true },
        }).write('managed/managed-settings.d/10.json', {
            enabledPlugins: { 'x@m': false, 'y@m': true },
        });
        expect(home.discover().plugins.map(({ key }) => key)).toEqual(['y@m']);
        expect(home.reasons()).toEqual({
            'claude:x@m': 'blocked by managed settings',
        });
    });

    it('survives missing files and broken JSON', () => {
        expect(home.discover()).toMatchObject({ plugins: [], skipped: [] });
        home.claude({ 'x@m': [user('gone')] });
        expect(home.reasons()['claude:x@m']).toMatch('its files are missing');
        home.write(
            'home/.claude/plugins/installed_plugins.json',
            '{ "plugins": {',
        );
        expect(home.discover().plugins).toEqual([]);
    });
});

it.each([
    ['empty lines', `description: a: b${'\n'.repeat(200_000)}y: [`],
    ['a long text', `description: a: b${'\n c: d'.repeat(30_000)}`],
    ['open braces', `description: ${'{{'.repeat(100_000)}`],
    ['spaces', `x: "\ny:${' '.repeat(200_000)}a\u2028b`],
])('goes through a hostile frontmatter in good time: %s', (_what, text) => {
    home.write('c/skills/s/SKILL.md', `---\n${text}\n---\nBody`).claude({
        'x@m': [{ scope: 'user', installPath: home.at('c') }],
    });
    const start = performance.now();
    expect(home.ids()).toEqual(['x:s']);
    expect(performance.now() - start).toBeLessThan(2_000);
});
