import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { Rig } from './rig.ts';

const rig = new Rig();
const CONFIG = `${rig.root}/home/.codex/config.toml`;

const file = (path: string, frontmatter: string, body = 'x') =>
    rig.write(path, `---\n${frontmatter}\n---\n${body}\n`);

/** Each kind of plugin has a marketplace of its own: a folder is one of Codex CLI or of Claude Code. */
const install = async (market: string, list: string, plugins: string[]) => {
    rig.write(`${market}/${list}`, {
        name: market,
        owner: { name: 'Test' },
        plugins: plugins.map((name) => ({
            name,
            source: list.startsWith('.agents')
                ? { source: 'local', path: `./${name}` }
                : `./${name}`,
            description: 'A test plugin',
        })),
    });
    const add = ['plugin', 'marketplace', 'add', `${rig.root}/${market}`];
    await rig.cli('codex', ...add);
    for (const name of plugins)
        await rig.cli('codex', 'plugin', 'add', `${name}@${market}`);
};

/** Runs with something more in the user's config. */
const withConfig = async (text: string, check: () => Promise<void>) => {
    const before = readFileSync(CONFIG, 'utf8');
    writeFileSync(CONFIG, `${before}\n${text}\n`);
    try {
        await check();
    } finally {
        writeFileSync(CONFIG, before);
    }
};

interface Listed {
    plugins: { name: string; root: string; skills: { id: string }[] }[];
}
const listed = async () =>
    JSON.parse(await rig.bridge('list', '--json')) as Listed;
const ours = async () =>
    (await listed()).plugins
        .flatMap(({ skills }) => skills.map(({ id }) => id))
        .sort();
const theirs = () => rig.codexSkills();

const VERBATIM =
    'root ${CLAUDE_PLUGIN_ROOT} ${PLUGIN_ROOT} args $ARGUMENTS $1 shell !`echo sh-$((40 + 2))`';

beforeAll(async () => {
    const openai = 'openai/own';
    rig.write(`${openai}/.codex-plugin/plugin.json`, {
        name: 'own',
        version: '1.0.0',
        description: 'A test plugin',
    });
    file(
        `${openai}/skills/greet/SKILL.md`,
        'name: greet\ndescription: Greets',
        VERBATIM,
    );
    file(
        `${openai}/skills/folder/SKILL.md`,
        'name: given\ndescription: Named otherwise',
    );
    file(`${openai}/skills/a/b/SKILL.md`, 'name: deep\ndescription: Deep');
    file(
        `${openai}/skills/flags/SKILL.md`,
        'name: flags\ndescription: Flags\ndisable-model-invocation: true\nuser-invocable: false',
    );
    // An `openai.yaml` that isn't valid counts for nothing.
    rig.write(
        `${openai}/skills/flags/agents/openai.yaml`,
        'policy: {allow_implicit_invocation: false, products: [{toString: x}]}',
    );
    // Codex CLI drops all of these.
    file(`${openai}/skills/silent/SKILL.md`, 'name: silent');
    file(
        `${openai}/skills/twice/SKILL.md`,
        'name: twice\ndescription: a\ndescription: b',
    );
    file(
        `${openai}/skills/meta/SKILL.md`,
        'name: meta\ndescription: a\nmetadata: x',
    );
    file(`${openai}/skills/list/SKILL.md`, 'name: [list]\ndescription: a');
    rig.write(
        `${openai}/skills/mark/SKILL.md`,
        '\uFEFF---\nname: mark\ndescription: a\n---\nx',
    );
    file(`${openai}/skills/manual/SKILL.md`, 'name: manual\ndescription: Hand');
    rig.write(
        `${openai}/skills/manual/agents/openai.yaml`,
        'policy:\n  allow_implicit_invocation: false\n',
    );

    const claude = 'anthropic/theirs';
    rig.write(`${claude}/.claude-plugin/plugin.json`, {
        name: 'theirs',
        version: '1.0.0',
        description: 'A test plugin',
    });
    file(`${claude}/skills/look/SKILL.md`, 'name: look\ndescription: Looks');
    file(`${claude}/commands/say.md`, 'description: Says', 'Say it');
    file(`${claude}/commands/sub/Up Per.md`, 'description: Nested', 'two');
    file(`${claude}/commands/args.md`, 'description: Args', 'Do $ARGUMENTS');
    file(`${claude}/commands/shell.md`, 'description: Shell', 'Run !`ls`');
    file(`${claude}/commands/at.md`, 'description: At', 'See @a.md');
    rig.write(`${claude}/commands/silent.md`, 'No description');
    file(
        `${claude}/agents/rev.md`,
        'name: rev\ndescription: AGENT-MARK',
        'AGENT-MARK',
    );
    rig.write(`${claude}/.app.json`, { apps: {} });

    const standard = 'standard/std';
    rig.write(`${standard}/plugin.json`, {
        $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
        name: 'std',
        description: 'A test plugin',
    });
    file(`${standard}/skills/one/SKILL.md`, 'name: other\ndescription: One');
    file(`${standard}/skills/a/b/SKILL.md`, 'name: deep\ndescription: Deep');
    file(`${standard}/commands/go.md`, 'description: Goes', 'Go');

    await install('openai', '.agents/plugins/marketplace.json', ['own']);
    await install('anthropic', '.claude-plugin/marketplace.json', ['theirs']);
    await install('standard', '.agents/plugins/marketplace.json', ['std']);
    await rig.startOpencode();
    await vi.waitFor(async () => expect(await rig.skills()).not.toEqual([]), {
        timeout: 30_000,
    });
});
afterAll(() => rig.stop());

it('has the skills that Codex CLI offers its model, for each kind of plugin', async () => {
    const offered = await theirs();
    expect(offered).toEqual([
        'own:deep',
        'own:flags',
        'own:given',
        'own:greet',
        'std:other',
        'theirs:look',
        'theirs:source-command-say',
        'theirs:source-command-sub-up-per',
    ]);
    // Codex CLI keeps the one that only the user may start from its model, and so from this list.
    const all = [...offered, 'own:manual'].sort();
    expect(await ours()).toEqual(all);
    expect((await rig.skills()).sort()).toEqual(all);
});

it('names what is missing, and why', async () => {
    const text = await rig.bridge('list');
    expect(text).toContain('+ theirs@anthropic (codex): 3 skills');
    expect(text).toContain('not carried over: agents, apps');
    for (const line of [
        'command theirs:args: Codex CLI converts none that uses arguments',
        'command theirs:shell: Codex CLI converts none that embeds shell commands',
        'command theirs:at: Codex CLI converts none that refers to a file with @',
        'command theirs:silent: Codex CLI converts none without a description',
        'command std:go: Codex CLI takes no commands from an Agent Plugins package',
    ])
        expect(text).toContain(`- ${line}`);
});

it('gives the model the text of a skill as it is written, as Codex CLI does', async () => {
    // Typed there, a skill comes in a message of its own, beside the prompt.
    const requests = await rig.codexPrompt('$own:greet please $1');
    const theirText = requests[0]?.messages.map(({ content }) =>
        Array.isArray(content)
            ? content.map(({ text }: { text?: string }) => text).join('')
            : String(content),
    );
    expect(theirText?.at(-1)).toContain(VERBATIM);
    expect(theirText).toContain('$own:greet please $1');

    const started = await rig.send('command', {
        name: 'own:greet',
        text: 'please $1',
    });
    expect(started).toContain(VERBATIM);
    expect(started).toContain('please $1');
    const loaded = await rig.send('prompt', { text: 'CALL own:greet' }, 2);
    expect(loaded).toContain(VERBATIM);
    expect(loaded).toContain('<id>theirs:source-command-say</id>');
    expect(loaded).not.toContain('<id>own:manual</id>');
});

it("does not see a plugin's agents in Codex CLI either", async () => {
    const [request] = await rig.codexPrompt('hi');
    // The plugin itself is there.
    expect(JSON.stringify(request)).toContain('theirs:look');
    expect(JSON.stringify(request)).not.toContain('AGENT-MARK');
});

it.each([
    ['a plugin by its default', '[plugins._default]\nenabled = false', 0],
    ['all plugins', '[features]\nplugins = false', 0],
    [
        'a skill by its name',
        '[[skills.config]]\nname = "own:greet"\nenabled = false',
        7,
    ],
    [
        'a skill by its name between what Rust takes for spaces',
        '[[skills.config]]\nname = "\\u0085own:greet\\u0085"\nenabled = false',
        7,
    ],
    [
        'no skill by a name with a byte order mark',
        '[[skills.config]]\nname = "\\uFEFFown:greet"\nenabled = false',
        8,
    ],
    [
        'a skill by its path',
        '[[skills.config]]\npath = "plugins/cache/openai/own/1.0.0/skills/greet/SKILL.md"\nenabled = false',
        7,
    ],
])('has off what Codex CLI has off: %s', async (_what, config, count) => {
    // The CLI writes `enabled = true` for what it installs, which the default doesn't reach.
    const before = readFileSync(CONFIG, 'utf8');
    if (config.includes('_default'))
        writeFileSync(CONFIG, before.replaceAll('enabled = true\n', ''));
    try {
        await withConfig(config, async () => {
            const offered = await theirs();
            expect(offered).toHaveLength(count);
            expect((await ours()).filter((id) => id !== 'own:manual')).toEqual(
                offered,
            );
        });
    } finally {
        writeFileSync(CONFIG, before);
    }
});

it.each([
    ['a switch of a wrong type', '[plugins."z@z"]\nenabled = "SECRET-MARK"'],
    ['a skill without a switch', '[[skills.config]]\nname = "SECRET-MARK"'],
    [
        "a plugin's number for a text",
        '[plugins."z@z"]\nremote_plugin_id = 3\nnote = "SECRET-MARK"',
    ],
    [
        'an unknown kind of marketplace',
        '[marketplaces.z]\nsource_type = "SECRET-MARK"',
    ],
    [
        'a skill setting of a wrong type',
        '[skills]\ninclude_instructions = "SECRET-MARK"',
    ],
    [
        'a feature with a table for a switch',
        '[features]\nhooks = {enabled = "SECRET-MARK"}',
    ],
    ['an app that is no table', '[plugins."z@z"]\napps.a = "SECRET-MARK"'],
    ['a line that is no TOML', 'SECRET-MARK SECRET-MARK'],
])(
    'loads nothing where Codex CLI refuses its config: %s',
    async (_, config) => {
        await withConfig(config, async () => {
            await expect(rig.codexSkills()).rejects.toThrow();
            const text = await rig.bridge('list');
            expect(text).toContain('not a valid config');
            expect(text).not.toContain('SECRET-MARK');
            expect(await ours()).toEqual([]);
        });
    },
);

it('takes a table for the same features as Codex CLI, of those that it has', async () => {
    const names = (await rig.cli('codex', 'features', 'list'))
        .split('\n')
        .flatMap((line) => /^\w+(?=\s)/.exec(line) ?? []);
    expect(names).toContain('plugins');
    // Its old names, which it doesn't list.
    names.push('codex_hooks', 'connectors', 'web_search');
    const refuses = async (feature: string) => {
        let isRefused = false;
        await withConfig(`[features]\n${feature}`, async () => {
            isRefused = await rig.cli('codex', 'features', 'list').then(
                () => false,
                () => true,
            );
            const text = await rig.bridge('list');
            expect(text.includes('not a valid config'), feature).toBe(
                isRefused,
            );
        });
        return isRefused;
    };
    const tables: string[] = [];
    for (const name of names)
        if (!(await refuses(`${name} = {}`))) tables.push(name);
    expect(tables).toContain('code_mode');
    for (const name of [...tables, 'tool_registry'])
        await refuses(`${name} = true`);
}, 180_000);

it('uses the version that Codex CLI uses', async () => {
    const cache = 'home/.codex/plugins/cache/openai/own';
    const added: string[] = [];
    try {
        for (const version of [
            '1.0.0-beta.2',
            '1.9.0',
            '1.10.0-beta.10',
            '1.10.0',
            '1.10.0+b1',
            'unknown',
            'local',
        ]) {
            added.push(version);
            rig.write(`${cache}/${version}/.codex-plugin/plugin.json`, {
                name: 'own',
            });
            const name = `v-${version.replace(/\W/g, '-')}`;
            file(
                `${cache}/${version}/skills/v/SKILL.md`,
                `name: ${name}\ndescription: v`,
            );
            const own = (ids: string[]) =>
                ids.filter(
                    (id) => id.startsWith('own:') && id !== 'own:manual',
                );
            const offered = own(await theirs());
            expect(own(await ours())).toEqual(offered);
            if (version !== '1.0.0-beta.2')
                expect(offered).toEqual([`own:${name}`]);
        }
    } finally {
        for (const version of added)
            rmSync(`${rig.root}/${cache}/${version}`, { recursive: true });
    }
});

it("obeys a repository's config when it turns a plugin off, never on, trusted or not", async () => {
    const path = `${rig.project}/.codex/config.toml`;
    const trust = `[projects."${rig.project}"]\ntrust_level = "trusted"`;
    const set = (enabled: boolean) =>
        rig.write(
            'project/.codex/config.toml',
            `[plugins."own@openai"]\nenabled = ${enabled}\n`,
        );
    const off = '- own@openai (codex): disabled in Codex CLI';
    try {
        set(false);
        expect(await theirs()).toContain('own:greet');
        expect(await rig.bridge('list')).toContain(off);
        await withConfig(trust, async () => {
            expect(await theirs()).not.toContain('own:greet');
            expect(await rig.bridge('list')).toContain(off);
        });

        set(true);
        const before = readFileSync(CONFIG, 'utf8');
        const user = '[plugins."own@openai"]\nenabled = ';
        expect(before).toContain(`${user}true`);
        writeFileSync(CONFIG, before.replace(`${user}true`, `${user}false`));
        try {
            await withConfig(trust, async () => {
                expect(await theirs()).toContain('own:greet');
                expect(await rig.bridge('list')).toContain(off);
            });
        } finally {
            writeFileSync(CONFIG, before);
        }
    } finally {
        rmSync(path);
    }
});

it('follows a switch and a removal without a restart', async () => {
    const eventually = (check: () => Promise<void>) =>
        vi.waitFor(check, { timeout: 15_000, interval: 200 });
    await withConfig(
        '[[skills.config]]\nname = "own:greet"\nenabled = false',
        () =>
            eventually(async () => {
                const skills = await rig.skills();
                expect(skills).not.toContain('own:greet');
                expect(skills).toContain('own:given');
            }),
    );
    await eventually(async () =>
        expect(await rig.skills()).toContain('own:greet'),
    );
    const before = readFileSync(CONFIG, 'utf8');
    writeFileSync(
        CONFIG,
        before.replaceAll('enabled = true', 'enabled = false'),
    );
    await eventually(async () => expect(await rig.skills()).toEqual([]));
    writeFileSync(CONFIG, before);
    await eventually(async () =>
        expect(await rig.skills()).toContain('own:greet'),
    );
    await rig.cli('codex', 'plugin', 'remove', 'own@openai');
    await eventually(async () => {
        const skills = await rig.skills();
        expect(skills).not.toContain('own:greet');
        expect(skills).toContain('theirs:look');
    });
});
