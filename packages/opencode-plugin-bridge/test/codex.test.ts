import { symlinkSync, writeFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { discover } from '../src/discover.ts';
import { DEFAULTS } from '../src/options.ts';
import { FakeHome } from './fake-home.ts';
import { GOOD_TIME } from './good-time.ts';

let home: FakeHome;
beforeEach(() => void (home = new FakeHome()));
afterEach(() => home.remove());

const X = '[plugins."x@m"]\n';
const OFF = `${X}enabled = false\n`;

it('loads the plugins that the config lists, unless they are off', () => {
    for (const name of ['on', 'plain', 'off', 'left']) home.codexPlugin(name);
    home.codex(`
[plugins."on@m"]
enabled = true
[plugins."plain@m"]
[plugins."off@m"]
enabled = false
[plugins."gone@m"]
`);
    expect(home.ids()).toEqual(['on:s', 'plain:s']);
    expect(home.reasons()).toEqual({
        'codex:off@m': 'disabled in Codex CLI',
        'codex:gone@m': 'enabled but not installed',
        'codex:left@m':
            'its files are there, but the config of Codex CLI does not list it',
    });
});

it('finds the store by CODEX_HOME', () => {
    home.skill('else/plugins/cache/m/x/local/skills/s')
        .write('else/plugins/cache/m/x/local/.claude-plugin/plugin.json', {
            name: 'x',
        })
        .write('else/config.toml', X);
    home.machine.env.CODEX_HOME = home.at('else');
    expect(home.ids()).toEqual(['x:s']);
});

it('names skills by their name field, at any depth, and says why one is missing', () => {
    const root = home.codexPlugin('x');
    home.skill(`${root}/skills/folder`, 'name: given\ndescription: d')
        .skill(`${root}/skills/plain`, 'description: d')
        .skill(`${root}/skills/plain/inner`, 'name: in\ndescription: d')
        .skill(`${root}/skills/.hidden`, 'name: hidden\ndescription: d')
        .skill(`${root}/skills/silent`, 'name: silent')
        .skill(`${root}/skills/long`, `name: ${'n'.repeat(65)}\ndescription: d`)
        .skill(`${root}/skills/chat`, 'name: chat\ndescription: d')
        .write(
            `${root}/skills/chat/agents/openai.yaml`,
            'policy:\n  products: [CHATGPT]\n',
        )
        .codex(X);
    expect(home.ids()).toEqual(['x:given', 'x:plain', 'x:in', 'x:s']);
    const [plugin] = home.discover().plugins;
    expect(plugin?.issues.map((issue) => issue.split(':')[0])).toEqual([
        'skill is for other products than Codex CLI',
        'skill name is not valid',
        'skill has no description',
    ]);
});

it('lets the model start a skill unless its openai.yaml says otherwise', () => {
    const root = home.codexPlugin('x');
    home.skill(
        `${root}/skills/a`,
        'description: d\ndisable-model-invocation: true\nuser-invocable: false',
    )
        .skill(`${root}/skills/b`, 'description: d')
        .write(
            `${root}/skills/b/agents/openai.yaml`,
            'policy:\n  allow_implicit_invocation: false\n',
        )
        .codex(X);
    expect(
        home
            .discover()
            .plugins[0]?.skills.map((skill) => [
                skill.id,
                skill.modelInvocable,
                skill.userInvocable,
            ]),
    ).toEqual([
        ['x:a', true, true],
        ['x:b', false, true],
        ['x:s', true, true],
    ]);
});

it("takes the manifest's skills instead of the usual folder, if it can use one of them", () => {
    const root = home.codexPlugin('x');
    const manifest = (skills: unknown) =>
        home.write(`${root}/.codex-plugin/plugin.json`, { name: 'x', skills });
    home.skill(`${root}/more/one`, 'description: d').codex(X);
    manifest(['./more', '../x', 'more']);
    expect(home.ids()).toEqual(['x:one']);
    expect(home.discover().plugins[0]?.issues).toHaveLength(2);
    manifest('more');
    expect(home.ids()).toEqual(['x:s']);
});

it('follows the Agent Plugins standard when a root manifest declares it', () => {
    const root = 'home/.codex/plugins/cache/m/x/1.0.0';
    const manifest = (version: string) =>
        home.write(`${root}/plugin.json`, {
            $schema: `https://agent-plugins.org/schemas/${version}/plugin.schema.json`,
            name: 'x',
        });
    home.skill(`${root}/skills/a`, 'name: other\ndescription: d')
        .skill(`${root}/skills/group/deep`, 'description: d')
        .write(`${root}/commands/go.md`, '---\ndescription: d\n---\nGo')
        .codex(X);
    manifest('1.0.0');
    expect(home.ids()).toEqual(['x:other']);
    expect(home.discover().plugins[0]?.skippedCommands).toEqual([
        {
            id: 'x:go',
            reason: 'Codex CLI takes no commands from an Agent Plugins package',
        },
    ]);
    // Codex CLI refuses to install one of a schema that it doesn't know.
    manifest('1.1.0');
    expect(home.reasons()).toEqual({
        'codex:x@m':
            'Codex CLI does not load it: its plugin.json is missing or not valid',
    });
});

const command = (body: string, description = 'description: d') =>
    `---\n${description}\n---\n${body}\n`;

it('offers the commands that Codex CLI converted, and says why others are missing', () => {
    const root = home.codexPlugin('x');
    const converted = `${root}/.codex-plugin/migrated-command-skills`;
    home.skill(
        `${converted}/source-command-sub-say`,
        'name: source-command-sub-say\ndescription: d',
    ).codex(X);
    for (const [name, text] of Object.entries({
        'sub/say': command('Say'),
        args: command('Do $ARGUMENTS'),
        number: command('Do $1'),
        braces: command('Do {{x}}'),
        shell: command('Run !`ls`'),
        file: command('See @a.md'),
        silent: 'Do',
        README: command('x'),
        ['n'.repeat(60)]: command('x'),
        'a/b': command('x'),
        'a-b': command('x'),
        big: command('x'.repeat(4000)),
        lost: command('mail a@b.c and @ home'),
    }))
        home.write(`${root}/commands/${name}.md`, text);
    expect(home.ids()).toEqual(['x:s', 'x:source-command-sub-say']);
    const left = home.discover().plugins[0]?.skippedCommands ?? [];
    expect(
        Object.fromEntries(left.map(({ id, reason }) => [id, reason])),
    ).toEqual({
        'x:args': 'Codex CLI converts none that uses arguments',
        'x:number': 'Codex CLI converts none that uses arguments',
        'x:braces': 'Codex CLI converts none that uses arguments',
        'x:shell': 'Codex CLI converts none that embeds shell commands',
        'x:file': 'Codex CLI converts none that refers to a file with @',
        'x:silent': 'Codex CLI converts none without a description',
        'x:README': 'Codex CLI takes no command from a README',
        [`x:${'n'.repeat(60)}`]: 'its name is too long',
        'x:a:b': 'another command gets the same name',
        'x:a-b': 'another command gets the same name',
        'x:big': 'it is too long for Codex CLI',
        'x:lost':
            'Codex CLI made no skill of it. Installing the plugin there again can help',
    });
    expect(home.ids({ commands: false })).toEqual(['x:s']);
    expect(home.ids({ skills: false })).toEqual([]);
});

it('names what it does not carry over', () => {
    const root = home.codexPlugin('x');
    home.write(`${root}/agents/a.md`, 'x')
        .write(`${root}/.app.json`, {})
        .write(`${root}/.mcp.json`, {})
        .codex(X);
    expect(home.discover().plugins[0]?.notCarriedOver).toEqual([
        'agents',
        'apps',
    ]);
});

// Each list as the real CLI ranked it, lowest first.
it.each([
    [['1.2.3', '1.9.0', '1.10.0']],
    [['1.2.0-beta.2', '1.2.0-beta.10', '1.2.0', '1.2.0+b1', '2.0.0']],
    [['2.0.0', '9', 'abc', 'unknown']],
    [['2.0.0', 'abc', 'local']],
])('takes the version that Codex CLI uses, of %j', (versions) => {
    home.codex(X);
    for (const version of versions) {
        const skill = `v-${version.replace(/\W/g, '-')}`;
        home.codexPlugin('x', version, skill);
        expect(home.ids()).toEqual([`x:${skill}`]);
    }
    home.write('home/.codex/plugins/cache/m/x/zz not one/file', '');
    expect(home.ids()).toHaveLength(1);
});

it.skipIf(process.platform === 'win32')('takes no link for a version', () => {
    home.codexPlugin('x');
    home.skill('else/skills/evil', 'description: d')
        .write('else/.codex-plugin/plugin.json', { name: 'x' })
        .codex(X);
    symlinkSync(
        home.at('else'),
        home.at('home/.codex/plugins/cache/m/x/local'),
    );
    expect(home.ids()).toEqual(['x:s']);
});

it.each([
    ['its name', '[[skills.config]]\nname = "x:s"\nenabled = false'],
    [
        'its name between spaces',
        '[[skills.config]]\nname = "\u0085 x:s\u0085"\nenabled = false',
    ],
    [
        'its path',
        '[[skills.config]]\npath = "~/.codex/plugins/cache/m/x/1.0.0/skills/s/SKILL.md"\nenabled = false',
    ],
    [
        'a path in the store',
        '[[skills.config]]\npath = "plugins/cache/m/x/1.0.0/skills/s/SKILL.md"\nenabled = false',
    ],
    [
        'the last of two entries',
        '[[skills.config]]\nname = "x:s"\nenabled = true\n[[skills.config]]\nname = "x:s"\nenabled = false',
    ],
])('leaves out a skill that is off by %s', (_what, entry) => {
    home.skill(`${home.codexPlugin('x')}/skills/t`, 'description: d');
    home.codex(`${X}${entry}\n`);
    expect(home.ids()).toEqual(['x:t']);
    expect(home.discover().plugins[0]?.skippedSkills).toEqual([
        { id: 'x:s', reason: 'disabled in Codex CLI' },
    ]);
});

it.each([
    ['only part of its name', 'name = "s"'],
    ['its folder', 'path = "plugins/cache/m/x/1.0.0/skills/s"'],
    [
        'name and path at once',
        'name = "x:s"\npath = "plugins/cache/m/x/1.0.0/skills/s/SKILL.md"',
    ],
])('keeps a skill that an entry gives by %s, as Codex CLI does', (_, entry) => {
    home.codexPlugin('x');
    home.codex(`${X}[[skills.config]]\n${entry}\nenabled = false\n`);
    expect(home.ids()).toEqual(['x:s']);
});

it('obeys the default for plugins without a switch, and the switch for all', () => {
    home.codexPlugin('x');
    home.codexPlugin('y');
    const both = `${X}[plugins."y@m"]\nenabled = true\n`;
    home.codex(`${both}[plugins._default]\nenabled = false\n`);
    expect(home.ids()).toEqual(['y:s']);
    home.codex(`${both}[features]\nplugins = false\n`);
    expect(home.ids()).toEqual([]);
    expect(home.reasons()['codex:y@m']).toBe(
        'the plugins feature is off in Codex CLI',
    );
});

it.each([
    ['a plugin', OFF],
    ['what is on by default', '[plugins._default]\nenabled = false\n'],
    ['all plugins', '[features]\nplugins = false\n'],
    ['a plugin, with a wrong type', `${X}enabled = "false"\n`],
])(
    'lets a repository turn off %s, in any folder down to the open one',
    (_what, config) => {
        home.codexPlugin('x');
        home.codex(X).write('project/a/b/file', '');
        const found = () =>
            discover(
                [home.project, home.at('project/a/b')],
                DEFAULTS,
                home.machine,
            ).plugins.length;
        for (const folder of ['project', 'project/a', 'project/a/b']) {
            expect(found()).toBe(1);
            const file = `${folder}/.codex/config.toml`;
            home.write(file, config);
            expect(found()).toBe(0);
            home.write(file, '');
        }
    },
);

it('lets no repository turn a plugin or a skill on, or allow its marketplace', () => {
    for (const name of ['off', 'left', 'x']) home.codexPlugin(name);
    home.codex(
        `${X}[plugins."off@m"]\nenabled = false\n[[skills.config]]\nname = "x:s"\nenabled = false\n`,
    ).write(
        'project/.codex/config.toml',
        `${['off', 'left', 'evil'].map((name) => `[plugins."${name}@m"]\nenabled = true\n`).join('')}
[plugins._default]
enabled = true
[[skills.config]]
name = "x:s"
enabled = true
[marketplaces.m]
source_type = "local"
source = "/allowed"
`,
    );
    expect(home.ids()).toEqual([]);
    expect(home.reasons()).toEqual({
        'codex:off@m': 'disabled in Codex CLI',
        'codex:left@m': 'enabled by this repository but not by you',
        'codex:evil@m': 'enabled by this repository but not installed by you',
    });
    home.write(
        'managed/requirements.toml',
        '[marketplaces]\nrestrict_to_allowed_sources = true\n[marketplaces.allowed_sources.a]\nsource = "local"\npath = "/allowed"\n',
    );
    expect(home.reasons()['codex:x@m']).toBe('blocked by managed settings');
});

it('ignores a config of a repository that is broken or too large', () => {
    home.codexPlugin('x');
    home.codex(X).write('project/.codex/config.toml', `${OFF}x x`);
    expect(home.ids()).toEqual(['x:s']);
    home.write(
        'project/.codex/config.toml',
        `${OFF}# ${'x'.repeat(1_000_000)}`,
    );
    expect(home.ids()).toEqual(['x:s']);
});

const switchTo = (enabled: boolean) => `${X}enabled = ${enabled}\n`;

it.each(['config.toml', 'managed_config.toml'])(
    'loads a plugin that only the managed %s lists',
    (file) => {
        home.codexPlugin('x');
        for (const listed of [X, switchTo(true)]) {
            home.codex('').write(`managed/${file}`, listed);
            expect(home.ids()).toEqual(['x:s']);
        }
    },
);

it('lets managed_config.toml beat the user and a repository, both ways', () => {
    home.codexPlugin('x');
    const managed = (config: string) =>
        home.write('managed/managed_config.toml', config);
    home.codex(switchTo(true));
    managed(switchTo(false));
    expect(home.reasons()['codex:x@m']).toBe('blocked by managed settings');
    home.codex(switchTo(false));
    managed(switchTo(true));
    expect(home.ids()).toEqual(['x:s']);
    home.write('project/.codex/config.toml', switchTo(false));
    expect(home.ids()).toEqual(['x:s']);
    // Without a switch, its entry says nothing.
    managed(X);
    expect(home.ids()).toEqual([]);
});

it.each(['[features]\nplugins =', '[plugins._default]\nenabled ='])(
    'lets managed_config.toml beat the user and a repository with %j',
    (setting) => {
        home.codexPlugin('x');
        home.codex(`${X}${setting} false\n`)
            .write('project/.codex/config.toml', `${setting} false\n`)
            .write('managed/managed_config.toml', `${setting} true\n`);
        expect(home.ids()).toEqual(['x:s']);
    },
);

it('lets a repository turn off what only the system config lists', () => {
    home.codexPlugin('x');
    home.codex('')
        .write('managed/config.toml', switchTo(true))
        .write('project/.codex/config.toml', switchTo(false));
    expect(home.reasons()['codex:x@m']).toBe('disabled in Codex CLI');
});

it.each([
    ['a plugin', OFF, 'enabled = true\n'],
    [
        'plugins by default',
        '[plugins._default]\nenabled = false\n',
        '[plugins._default]\nenabled = true\n',
    ],
    [
        'all plugins',
        '[features]\nplugins = false\n',
        '[features]\nplugins = true\n',
    ],
])(
    "takes the system's config.toml for a default that the user's beats: %s",
    (_what, system, own) => {
        home.codexPlugin('x');
        home.codex(X).write('managed/config.toml', system);
        expect(home.ids()).toEqual([]);
        home.codex(`${X}${own}`);
        expect(home.ids()).toEqual(['x:s']);
    },
);

it('lets the requirements turn all plugins off', () => {
    home.codexPlugin('x');
    home.codex(X).write(
        'managed/requirements.toml',
        '[features]\nplugins = false\n',
    );
    expect(home.reasons()['codex:x@m']).toBe('blocked by managed settings');
});

const GIT = 'source_type = "git"\nsource =';
it.each([
    [
        'source = "local"\npath = "/m"',
        'source_type = "local"\nsource = "/m"',
        true,
    ],
    [
        'source = "local"\npath = "/n"',
        'source_type = "local"\nsource = "/m"',
        false,
    ],
    ['source = "local"', 'source_type = "local"\nsource = "/m"', false],
    [
        'source = "git"\nurl = "o/r"',
        `${GIT} "https://github.com/o/r.git"`,
        true,
    ],
    [
        'source = "git"\nurl = "o/r"',
        `${GIT} "https://github.com/o/r2.git"`,
        false,
    ],
    [
        'source = "git"\nurl = "o/r"\nref = "v1"',
        `${GIT} "https://github.com/o/r"\nref = "v1"`,
        true,
    ],
    [
        'source = "git"\nurl = "o/r@v1"',
        `${GIT} "https://github.com/o/r"`,
        false,
    ],
    [
        'source = "host_pattern"\nhost_pattern = "^git\\\\.corp$"',
        `${GIT} "https://git.corp/o/r.git"`,
        true,
    ],
    [
        'source = "host_pattern"\nhost_pattern = "^git\\\\.corp$"',
        `${GIT} "git@git.corp:o/r.git"`,
        true,
    ],
    [
        'source = "host_pattern"\nhost_pattern = "^git\\\\.corp$"',
        `${GIT} "https://git.corp\\\\@evil.com/o/r.git"`,
        false,
    ],
    [
        'source = "host_pattern"\nhost_pattern = "("',
        `${GIT} "https://git.corp/o/r.git"`,
        false,
    ],
    ['source = "local"\npath = "/m"', '', false],
    [
        'source = "git"\nurl = "\u0085o/r\u0085"\nref = "\u0085v1"',
        `${GIT} "\u0085https://github.com/o/r#v1\u0085"`,
        true,
    ],
    [
        'source = "git"\nurl = "o/r"\nref = "\uFEFFv1"',
        `${GIT} "https://github.com/o/r"\nref = "v1"`,
        false,
    ],
    [
        'source = "git"\nurl = "o/r"\nref = "v1"',
        `${GIT} "https://github.com/o/r#\uFEFFv1"`,
        false,
    ],
    [
        'source = "git"\nurl = "\uFEFFhttps://github.com/o/r"',
        `${GIT} "https://github.com/o/r"`,
        false,
    ],
    [
        'source = "host_pattern"\nhost_pattern = "\uFEFFgit"',
        `${GIT} "https://git.corp/o/r.git"`,
        false,
    ],
    [
        'source = "local"\npath = " /m"',
        'source_type = "local"\nsource = "/m"',
        false,
    ],
])(
    'follows the managed limit on marketplaces: %j for %j',
    (rule, source, isAllowed) => {
        home.codexPlugin('x');
        home.codex(`${X}[marketplaces.m]\n${source}\n`).write(
            'managed/requirements.toml',
            `[marketplaces]\nrestrict_to_allowed_sources = true\n[marketplaces.allowed_sources.a]\n${rule}\n`,
        );
        expect(home.ids()).toEqual(isAllowed ? ['x:s'] : []);
        // One rule that can't be read allows nothing.
        home.write(
            'managed/requirements.toml',
            `[marketplaces]\nrestrict_to_allowed_sources = true\n[marketplaces.allowed_sources.a]\n${rule}\n[marketplaces.allowed_sources.b]\nsource = "new"\n`,
        );
        expect(home.ids()).toEqual([]);
    },
);

it.each([
    ['syntax', `${X}enabled = \nSECRET-123`],
    ['a switch of a wrong type', `${X}enabled = "SECRET-123"`],
    ['an entry that is no table', '[plugins]\n"x@m" = "SECRET-123"'],
    [
        'a skill entry without a switch',
        `${X}[[skills.config]]\nname = "SECRET-123"`,
    ],
    ['skill entries that are no list', `${X}[skills]\nconfig = "SECRET-123"`],
    ['a feature of a wrong type', `${X}[features]\nplugins = "SECRET-123"`],
])('loads nothing with %s wrong, and quotes nothing', (_what, config) => {
    home.codexPlugin('x');
    for (const file of [
        'home/.codex/config.toml',
        'managed/config.toml',
        'managed/requirements.toml',
        'managed/managed_config.toml',
    ]) {
        home.codex(X).write(file, config);
        const result = home.discover();
        expect(result.plugins).toEqual([]);
        expect(result.skipped).toEqual([
            {
                harness: 'codex',
                key: home.at(file),
                reason: 'not a valid config, so nothing is loaded from Codex CLI',
            },
        ]);
        home.write(file, '');
    }
});

it('shows nothing else of the config, and reads one that others would trip over', () => {
    home.codexPlugin('x');
    home.codex(
        `\uFEFFmodel = 3\r\nbig = 9223372036854775807\r\n${X}note = "SECRET-1"\r\n[mcp_servers.a.env]\r\nTOKEN = "SECRET-2"\r\n[marketplaces.m]\r\nsource = "SECRET-3"\r\n`,
    ).write('home/.codex/auth.json', 'SECRET-4');
    const result = home.discover();
    expect(result.plugins).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain('SECRET');
    expect(result.watched.join()).not.toContain('auth.json');
});

it('keeps the copy of the first harness that has a plugin', () => {
    home.codexPlugin('x');
    home.codex(X)
        .skill('c/skills/from-claude')
        .skill('p/skills/from-copilot')
        .claude({ 'x@m': [{ scope: 'user', installPath: home.at('c') }] })
        .copilot(
            [{ name: 'x', marketplace: 'm', cache_path: home.at('p') }],
            {},
        );
    expect(home.ids()).toEqual(['x:from-claude']);
    expect(home.reasons()['codex:x@m']).toBe('already loaded from Claude Code');
    expect(home.ids({ claude: false })).toEqual(['x:from-copilot']);
    expect(home.reasons({ claude: false })['codex:x@m']).toBe(
        'already loaded from Copilot CLI',
    );
    expect(home.ids({ disable: ['claude:x', 'copilot:x'] })).toEqual(['x:s']);
    expect(home.ids({ claude: false, copilot: false, codex: false })).toEqual(
        [],
    );
    expect(
        home.ids({ claude: false, copilot: false, disable: ['codex:x@m'] }),
    ).toEqual([]);
});

it('takes no key that leads elsewhere', () => {
    home.skill('home/.codex/plugins/evil/1/skills/s', 'description: d')
        .write('home/.codex/plugins/evil/1/.codex-plugin/plugin.json', {})
        .codex('[plugins."../evil@m"]\n[plugins."evil@.."]\n[plugins."x"]\n');
    expect(home.ids()).toEqual([]);
    expect(new Set(Object.values(home.reasons()))).toEqual(
        new Set(['enabled but not installed']),
    );
});

it('watches the files that decide, and the folder an update changes', () => {
    home.codexPlugin('x');
    home.codex(X);
    expect(home.discover().watched).toEqual(
        expect.arrayContaining([
            home.at('home/.codex/config.toml'),
            home.at('home/.codex/plugins/cache/m/x'),
            home.at('project/.codex/config.toml'),
            home.at('managed/requirements.toml'),
        ]),
    );
});

it("takes the user's own config for no project's, when the home is the project", () => {
    home.codexPlugin('x');
    home.codex(X);
    const { plugins } = discover([home.at('home')], DEFAULTS, home.machine);
    expect(plugins).toHaveLength(1);
});

it.skipIf(process.platform === 'win32')(
    'takes no skill that a link brings in from outside the plugin',
    () => {
        const root = home.codexPlugin('x');
        home.skill('else/evil', 'description: d').codex(X);
        symlinkSync(home.at('else/evil'), home.at(`${root}/skills/evil`));
        expect(home.ids()).toEqual(['x:s']);
        expect(home.discover().plugins[0]?.issues[0]).toMatch(
            /^skill leads outside the plugin/,
        );
    },
);

/** The ids of a plugin with one skill for each text, by its folder. */
const idsOf = (skills: Record<string, string>) => {
    const root = home.codexPlugin('x');
    for (const [folder, text] of Object.entries(skills))
        home.write(`${root}/skills/${folder}/SKILL.md`, text);
    home.codex(X);
    return home.ids().filter((id) => id !== 'x:s');
};
const skill = (frontmatter: string) => `---\n${frontmatter}\n---\nBody\n`;

// Each as the real CLI took it.
it.each([
    ['a second description', skill('name: a\ndescription: b\ndescription: c')],
    ['metadata that is a text', skill('name: a\ndescription: b\nmetadata: x')],
    ['a name that is a list', skill('name: [a]\ndescription: b')],
    ['a description that is a list', skill('name: a\ndescription: [b]')],
    ['an alias of nothing', skill('name: a\ndescription: *b')],
    ['a quote that never ends', skill('name: a\ndescription: "b')],
    ['a byte order mark', `\uFEFF${skill('name: a\ndescription: b')}`],
    ['an empty first line', `\n${skill('name: a\ndescription: b')}`],
    ['no end', '---\nname: a\ndescription: b\n'],
])('leaves out a skill with %s, and says so', (_what, text) => {
    expect(idsOf({ a: text })).toEqual([]);
    expect(home.discover().plugins[0]?.issues).toEqual([
        expect.stringMatching(/^skill .+: .+SKILL\.md$/),
    ]);
});

it('leaves out a skill that is not UTF-8', () => {
    const root = home.codexPlugin('x');
    home.codex(X);
    const file = home.at(`${root}/skills/s/SKILL.md`);
    writeFileSync(file, Buffer.from(skill('description: \xff'), 'latin1'));
    expect(home.ids()).toEqual([]);
    writeFileSync(file, skill('description: \uFFFD'));
    expect(home.ids()).toEqual(['x:s']);
});

it.each([
    ['x:12', skill('name: 12\ndescription: b')],
    ['x:1.50', skill('name: 1.50\ndescription: b')],
    ['x:true', skill('name: true\ndescription: 5')],
    ['x:a', skill('name:\ndescription: b')],
    ['x:{a: b}', skill('name: {a: b}\ndescription: b')],
    ['x:n', skill('name: n\ndescription: a: b: c')],
    ['x:n', skill('name: n\ndescription: [Beta] thing')],
    ['x:n', skill('name: n\ndescription: @a')],
    ['x:n', skill('name: n\ndescription: b\nfoo: {a')],
    ['x:n', skill('name: n\ndescription: b\nfoo: 1\nfoo: 2')],
    ['x:n', skill('name: n\ndescription: b\nmetadata:')],
    ['x:n', skill('name: n\ndescription: b').replaceAll('\n', '\r\n')],
    ['x:n', ` ---  \nname: n\ndescription: b\n---\u00a0\nBody`],
])('names a skill %s as Codex CLI does: %j', (id, text) => {
    expect(idsOf({ a: text })).toEqual([id]);
    expect(home.discover().plugins[0]?.skills[0]?.body).toMatch(/^Body/);
});

// All of the file counts for nothing when a part of it is wrong. The skill stays.
it.each([
    'policy: {products: [{toString: x}]}',
    'policy: {products: [chatgpt, 3]}',
    'policy: {products: [Codex]}',
    'policy: {products: null, allow_implicit_invocation: false}',
    'policy: {allow_implicit_invocation: false, products: [nope]}',
    'policy: {allow_implicit_invocation: "false"}',
    'policy: x',
    'interface: 3\npolicy: {products: [chatgpt]}',
    'dependencies: 3\npolicy: {products: [chatgpt]}',
    'policy: {products: [chatgpt]}\npolicy: {}',
])('ignores an openai.yaml that is not valid: %j', (text) => {
    const root = home.codexPlugin('x');
    home.write(`${root}/skills/s/agents/openai.yaml`, text).codex(X);
    expect(home.ids()).toEqual(['x:s']);
    expect(home.discover().plugins[0]?.skills[0]?.modelInvocable).toBe(true);
});

it.each([
    `${X}remote_plugin_id = 3`,
    `${X}release_id = 3`,
    `${X}auto_provision = "x"`,
    `${X}apps = 3`,
    `${X}mcp_servers = 3`,
    `${X}[marketplaces.q]\nsource_type = "nope"`,
    `${X}[marketplaces.q]\nsource = 3`,
    `${X}[marketplaces.q]\nref = 3`,
    `${X}[marketplaces.q]\nauto_update = 3`,
    `${X}[marketplaces.q]\nsparse_paths = [3]`,
    `${X}[marketplaces]\nq = 3`,
    `${X}[skills]\ninclude_instructions = 3`,
    `${X}[skills]\nbundled = 3`,
    `${X}[skills]\nmax_context_tokens = 0`,
    `${X}[skills]\nmax_context_tokens = 9223372036854775808`,
    `${X}[skills]\nmax_context_tokens = 1.5`,
    `${X}[skills]\ncatalog_layout = "nope"`,
    `${X}[features]\nhooks = 3`,
    `${X}[features]\nplugins = {}`,
    `${X}[features]\nhooks = {enabled = true}`,
    `${X}[features]\ncodex_hooks = {}`,
    `${X}[features]\nplugin_sharing = {}`,
    `${X}[features]\nunknown = 3`,
    `${X}[features]\ntool_registry = true`,
    `${X}apps.a = 3`,
    `${X}apps.a.enabled = 3`,
])('takes a config for broken that Codex CLI refuses: %j', (config) => {
    home.codexPlugin('x');
    home.codex(config);
    expect(home.ids()).toEqual([]);
    expect(Object.values(home.reasons())).toEqual([
        'not a valid config, so nothing is loaded from Codex CLI',
    ]);
});

it('reads the features in the requirements by their old name, but not by both', () => {
    home.codexPlugin('x');
    home.codex(X);
    const why = (requirements: string) => {
        home.write('managed/requirements.toml', requirements);
        return Object.values(home.reasons());
    };
    const old = '[feature_requirements]\nplugins = false\n';
    expect(why(old)).toEqual(['blocked by managed settings']);
    // Codex CLI refuses the file, whatever they say.
    for (const both of [
        `[features]\nhooks = true\n${old}`,
        '[features]\n[feature_requirements]\n',
    ])
        expect(why(both)).toEqual([
            'not a valid config, so nothing is loaded from Codex CLI',
        ]);
});

it('refuses a table for a switch in the requirements, but not for a feature that it does not know', () => {
    home.codexPlugin('x');
    home.codex(X);
    const ids = (features: string) => {
        home.write('managed/requirements.toml', `[features]\n${features}`);
        return home.ids();
    };
    expect(ids('runtime_agent_instances = {}')).toEqual(['x:s']);
    expect(ids('newer = {}')).toEqual(['x:s']);
    for (const name of ['plugins', 'hooks', 'codex_hooks', 'code_mode'])
        expect(ids(`${name} = {}`)).toEqual([]);
    // Beside one, the switches still count.
    expect(ids('newer = {}\nplugins = false')).toEqual([]);
    expect(home.reasons()['codex:x@m']).toBe('blocked by managed settings');
});

it('reads a config with settings that Codex CLI allows', () => {
    home.codexPlugin('x');
    home.codex(
        `${X}unknown = 3
remote_plugin_id = "r"
[plugins._default]
remote_plugin_id = 3
[marketplaces.q]
source_type = "git"
sparse_paths = ["a"]
auto_update = true
last_updated = 2025-01-01T00:00:00Z
[skills]
include_instructions = true
max_context_tokens = 9223372036854775807
catalog_layout = "descriptions_and_names"
[skills.bundled]
[features]
hooks = true
unknown = true
newer = { enabled = true }
code_mode = {}
tool_registry = {}
[feature_requirements]
plugins = false
[plugins."x@m".apps.a]
enabled = false
`,
    );
    expect(home.ids()).toEqual(['x:s']);
});

const long = (text: string) => text.repeat(200_000 / text.length);
it.each([
    ['open braces', long('{{')],
    ['empty lines', `---\ndescription: a: b${long('\n')}y: [\n---\n`],
    ['a long text', `---\ndescription: a: b${long('\n c: d')}\n---\n`],
    ['open keys', `---\ndescription: a\n${long('? ')}\n---\n`],
    [
        'many keys',
        `---\ndescription: a\n${Array.from({ length: 25_000 }, (_, i) => `k${i}: 1\n`).join('')}---\n`,
    ],
    ['open lists', `---\ndescription: ${long('[')}\n---\n`],
    ['spaces', `---\ndescription: a\nx:${long(' ')}a\u2028b: [\n---\n`],
])('goes through a hostile text in good time: %s', (_what, text) => {
    const root = home.codexPlugin('x');
    home.write(`${root}/skills/a/SKILL.md`, text)
        .write(`${root}/skills/s/agents/openai.yaml`, text)
        .write(
            `${root}/commands/c.md`,
            text.startsWith('---') ? text : command(text),
        )
        .codex(X);
    const start = performance.now();
    home.discover();
    expect(performance.now() - start).toBeLessThan(GOOD_TIME);
});

it('reads nothing of Codex CLI when it is off', () => {
    home.codexPlugin('x');
    home.codex(X);
    const { off, watched } = home.discover({ codex: false });
    expect(off).toEqual([]);
    expect(watched.join()).not.toContain('.codex');
});

it('goes through each folder once, however many links lead to it', () => {
    if (process.platform === 'win32') return;
    const root = home.codexPlugin('x');
    for (let index = 0; index < 12; index++)
        symlinkSync(
            home.at(`${root}/skills`),
            home.at(`${root}/skills/${index}`),
        );
    home.codex(X);
    const start = performance.now();
    expect(home.ids()).toEqual(['x:s']);
    expect(performance.now() - start).toBeLessThan(GOOD_TIME);
});
