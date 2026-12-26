import { readdirSync, rmSync } from 'node:fs';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { Rig } from './rig.ts';

const rig = new Rig();

const marketplace = (name: string, ...plugins: string[]) => {
    rig.write(`${name}/.claude-plugin/marketplace.json`, {
        name,
        owner: { name: 'Test' },
        plugins: plugins.map((plugin) => ({
            name: plugin,
            source: `./${plugin}`,
            description: 'A test plugin',
        })),
    });
    for (const plugin of plugins)
        rig.write(`${name}/${plugin}/.claude-plugin/plugin.json`, {
            name: plugin,
            version: '1.0.0',
            description: 'A test plugin',
        });
};
const file = (path: string, frontmatter: string, body: string) =>
    rig.write(path, `---\n${frontmatter}\n---\n${body}\n`);

beforeAll(async () => {
    marketplace('from-claude', 'alpha');
    file(
        'from-claude/alpha/skills/greet/SKILL.md',
        'name: greet\ndescription: Greets',
        'root ${CLAUDE_PLUGIN_ROOT}',
    );
    file(
        'from-claude/alpha/skills/renamed/SKILL.md',
        'name: other\ndescription: Named otherwise',
        'x',
    );
    file(
        'from-claude/alpha/skills/manual/SKILL.md',
        'description: Only by hand\ndisable-model-invocation: true',
        'Say $ARGUMENTS after !`echo sh-$((40 + 2))`',
    );
    file(
        'from-claude/alpha/commands/say.md',
        'description: Says',
        'Say $0 loudly',
    );
    file('from-claude/alpha/commands/sub/two.md', 'description: Nested', 'two');
    marketplace('from-copilot', 'beta', 'gamma');
    file(
        'from-copilot/beta/skills/folder/SKILL.md',
        'name: given\ndescription: Named by its field',
        'beta body',
    );
    file(
        'from-copilot/beta/skills/group/deep/SKILL.md',
        'name: deep\ndescription: Deep',
        'deep body',
    );
    file(
        'from-copilot/beta/commands/run.md',
        'description: Runs',
        'Run $ARGUMENTS ($1) and !`echo no`',
    );

    // Copilot CLI makes a data directory for an Agent Plugin that has an MCP server.
    for (const [name, folder] of [
        ['gamma', 'from-copilot/gamma'],
        ['direct', 'direct'],
    ]) {
        rig.write(`${folder}/plugin.json`, {
            $schema:
                'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
            name,
            version: '1.0.0',
            description: 'A test plugin',
        });
        rig.write(`${folder}/mcp.json`, {
            $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
            mcpServers: {
                idle: {
                    type: 'stdio',
                    command: process.execPath,
                    args: ['-e', 'process.stdin.resume()'],
                },
            },
        });
    }

    for (const [cli, market, ...plugins] of [
        ['claude', 'from-claude', 'alpha'],
        ['copilot', 'from-copilot', 'beta', 'gamma'],
    ] as const) {
        const add = ['plugin', 'marketplace', 'add', `${rig.root}/${market}`];
        await rig.cli(cli, ...add);
        for (const plugin of plugins)
            await rig.cli(cli, 'plugin', 'install', `${plugin}@${market}`);
    }
    await rig.cli('copilot', 'plugin', 'install', `${rig.root}/direct`);
    await rig.startOpencode();
    await vi.waitFor(async () => expect(await rig.skills()).not.toEqual([]), {
        timeout: 30_000,
    });
});
afterAll(() => rig.stop());

const ours = (names: string[], plugin: string) =>
    names.filter((name) => name.startsWith(`${plugin}:`)).sort();

it('lists the names Claude Code lists', async () => {
    const claude = await rig.claudeInit();
    expect(ours(claude.skills, 'alpha')).toEqual([
        'alpha:greet',
        'alpha:manual',
        'alpha:renamed',
    ]);
    expect(ours(await rig.skills(), 'alpha')).toEqual(
        ours(claude.skills, 'alpha'),
    );
    expect(ours(await rig.commands(), 'alpha')).toEqual(
        ours(claude.slash_commands, 'alpha'),
    );
});

it('lists the names Copilot CLI lists, behind the plugin name', async () => {
    const listed: { name: string; path: string }[] = JSON.parse(
        await rig.cli('copilot', 'skill', 'list', '--json'),
    );
    const names = listed
        .filter(({ path }) => path.includes('from-copilot'))
        .map(({ name }) => `beta:${name}`);
    expect(names.sort()).toEqual(['beta:deep', 'beta:given', 'beta:run']);
    expect(ours(await rig.commands(), 'beta')).toEqual(names);
    expect(ours(await rig.skills(), 'beta')).toEqual([
        'beta:deep',
        'beta:given',
    ]);
});

it('lets the model load a skill, and hides one only the user may start', async () => {
    const text = await rig.send('prompt', { text: 'CALL alpha:greet' }, 2);
    expect(text).toContain('<id>alpha:greet</id>');
    expect(text).toContain('<id>beta:given</id>');
    expect(text).not.toContain('<id>alpha:manual</id>');
    expect(text).toContain(`root ${rig.root}/from-claude/alpha`);
});

it('starts a skill from a mention', async () => {
    const text = await rig.send('prompt', {
        text: '@beta:given hi',
        skills: [{ id: 'beta:given' }],
    });
    expect(text).toContain('beta body');
});

it('starts skills and commands from a slash, with their arguments', async () => {
    const command = (name: string, text: string) =>
        rig.send('command', { name, text });
    expect(await command('alpha:say', 'hello world')).toContain(
        'Say hello loudly',
    );
    expect(await command('alpha:greet', 'please')).toMatch(
        /<skill_content name="alpha:greet">[^]*please/,
    );
    expect(await command('alpha:manual', 'hi !`echo pwned`')).toContain(
        'Say hi !`echo pwned` after sh-42',
    );
    expect(await command('beta:run', 'tests')).toContain(
        'Run tests () and !`echo no`',
    );
});

it('fills in a command as Copilot CLI does', async () => {
    const text = 'Run one two (two) and !`echo no`';
    expect(await rig.copilotSlash('/beta:run one two')).toContain(text);
    expect(
        await rig.send('command', { name: 'beta:run', text: 'one two' }),
    ).toContain(text);
});

it('knows the data directory Copilot CLI gives a plugin', async () => {
    await rig.copilotPrompt();
    const { plugins } = JSON.parse(await rig.bridge('list', '--json'));
    const known = plugins
        .filter(({ name }: { name: string }) =>
            ['direct', 'gamma'].includes(name),
        )
        .map(({ dataDir }: { dataDir: string }) => dataDir);
    const made = () => {
        const data = `${rig.root}/home/.copilot/plugin-data`;
        return readdirSync(data).flatMap((market) =>
            readdirSync(`${data}/${market}`).map(
                (plugin) => `${data}/${market}/${plugin}`,
            ),
        );
    };
    await vi.waitFor(() => expect(made().sort()).toEqual(known.sort()), {
        timeout: 10_000,
    });
});

it.each(['.claude/settings.json', '.github/copilot/settings.json'])(
    'obeys %s when it turns a plugin off, as Copilot CLI does in a trusted folder',
    async (settings) => {
        rig.write(`project/${settings}`, {
            enabledPlugins: { 'beta@from-copilot': false },
        });
        try {
            const off =
                '- beta@from-copilot (copilot): disabled in Copilot CLI';
            expect(await rig.bridge('list')).toContain(off);
            const skill = 'Named by its field';
            expect(await rig.copilotPrompt('--trust-folder')).not.toContain(
                skill,
            );
            expect(await rig.copilotPrompt()).toContain(skill);
        } finally {
            rmSync(`${rig.project}/${settings}`);
        }
        expect(await rig.bridge('list')).toContain('+ beta@from-copilot');
    },
);

it('follows plugins being disabled and enabled, without a restart', async () => {
    const eventually = (check: () => Promise<void>) =>
        vi.waitFor(check, { timeout: 15_000, interval: 200 });
    await rig.cli('claude', 'plugin', 'disable', 'alpha@from-claude');
    await rig.cli('copilot', 'plugin', 'disable', 'beta@from-copilot');
    await eventually(async () => {
        expect(await rig.skills()).toEqual([]);
        expect(await rig.commands()).toEqual([]);
    });
    expect(await rig.bridge('list')).toContain(
        '- alpha@from-claude (claude): disabled in Claude Code',
    );
    await rig.cli('claude', 'plugin', 'enable', 'alpha@from-claude');
    await eventually(async () =>
        expect(await rig.skills()).toContain('alpha:greet'),
    );
    expect(await rig.bridge('list')).toContain(
        '+ alpha@from-claude (claude): 3 skills, 2 commands',
    );
});
