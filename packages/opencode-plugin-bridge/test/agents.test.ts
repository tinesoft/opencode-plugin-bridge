import { symlinkSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isDenied, isToolDenied, withLimits } from '../src/agents.ts';
import { withoutTaken } from '../src/mcp.ts';
import type { Options } from '../src/options.ts';
import { FakeHome } from './fake-home.ts';

let home: FakeHome;
beforeEach(() => void (home = new FakeHome()));
afterEach(() => home.remove());

const agent = (file: string, frontmatter: string, body = 'Body') =>
    home.write(`${file}.md`, `---\n${frontmatter}\n---\n${body}\n`);
const run = { command: 'node', args: ['x'] };

/** What `list` and the host see, with the MCP servers the user configured in opencode. */
const found = (servers: string[] = [], options: Partial<Options> = {}) =>
    withLimits(home.discover(options).plugins, servers).flatMap(
        ({ agents }) => agents,
    );
const ids = (options: Partial<Options> = {}) =>
    found([], options).map(({ id }) => id);
const skipped = () =>
    Object.fromEntries(
        home
            .discover()
            .plugins.flatMap(({ skippedAgents }) => skippedAgents)
            .map(({ id, reason }) => [id, reason]),
    );

/** Whether the agent `p:x` may do something, such as `shell: git status`. */
const may = (action: string, resource = 'x', servers: string[] = []) => {
    const x = found(servers).find(({ id }) => id === 'p:x');
    if (!x) throw new Error('no agent p:x');
    return !isDenied(x.limits, action, [resource]);
};
const DELEGATION = [
    'opencode_session_create',
    'opencode_session_prompt',
    'automation_create',
    'automation_update',
];
const ACTIONS = [
    'read',
    'edit',
    'shell',
    'glob',
    'grep',
    'webfetch',
    'websearch',
    'skill',
    'subagent',
    'execute',
    'p_srv_hello',
    'p_srv_other',
    ...DELEGATION,
    'automation_delete',
    'automation_list',
    'opencode_list_mcp_resources',
    'opencode_read_mcp_resource',
    'opencode_worktree_create',
    'opencode_worktree_remove',
];
const allowed = (servers: string[] = []) =>
    ACTIONS.filter((action) => may(action, 'x', servers));
const notes = (servers: string[] = []) =>
    found(servers).flatMap((item) => item.notes);

describe('Claude Code', () => {
    beforeEach(() => {
        home.claude({
            'p@m': [{ scope: 'user', installPath: home.at('p') }],
        });
        home.write('p/.mcp.json', { mcpServers: { srv: run } });
    });
    const manifest = (fields: object) =>
        home.write('p/.claude-plugin/plugin.json', { name: 'p', ...fields });
    const x = (frontmatter: string) =>
        agent('p/agents/x', `description: d\n${frontmatter}`);

    it('names an agent after its folders, and its name field or file', () => {
        agent('p/agents/file', 'description: d');
        agent('p/agents/other', 'name: given\ndescription: d');
        agent('p/agents/sub/deep', 'name: inner');
        agent('p/agents/sub/more/x.agent', 'description: d');
        home.write('p/agents/README.md', 'No frontmatter');
        expect(ids().sort()).toEqual([
            'p:README',
            'p:file',
            'p:given',
            'p:sub:inner',
            'p:sub:more:x.agent',
        ]);
    });

    it("lets the manifest's files replace the default folder, and a marketplace entry add to it", () => {
        const entryDeclarations = { agents: ['./extra/entry.md'] };
        home.claude({
            'p@m': [
                {
                    scope: 'user',
                    installPath: home.at('p'),
                    entryDeclarations,
                },
            ],
        });
        agent('p/agents/sub/base', 'description: d');
        agent('p/extra/entry', 'description: d');
        agent('p/extra/one', 'description: d');
        expect(ids().sort()).toEqual(['p:entry', 'p:sub:base']);
        manifest({ agents: ['./extra/one.md', './agents/sub/base.md'] });
        expect(ids().sort()).toEqual(['p:base', 'p:entry', 'p:one']);
        manifest({ agents: [] });
        expect(ids()).toEqual(['p:entry']);
    });

    it('reports a manifest path that is no Markdown file, or leads outside', () => {
        agent('p/extra/one', 'description: d');
        agent('outside', 'description: d');
        manifest({ agents: ['./extra', '../outside.md', './missing.md'] });
        expect(ids()).toEqual([]);
        expect(home.discover().plugins[0]?.issues).toHaveLength(3);
    });

    it('leaves out an agent that is a link to outside the plugin', () => {
        agent('p/agents/a', 'description: d');
        agent('outside', 'description: d');
        symlinkSync(home.at('outside.md'), home.at('p/agents/link.md'));
        expect(ids()).toEqual(['p:a']);
        expect(skipped()['p:link']).toContain('leads outside the plugin');
    });

    it('skips two agents with one name, since either can win in Claude Code', () => {
        agent('p/agents/a', 'name: x\ntools: Bash');
        agent('p/agents/b', 'name: x\ntools: Read');
        expect(ids()).toEqual([]);
        expect(skipped()).toEqual({
            'p:x': 'another agent of the plugin has its name',
        });
    });

    it('loads an agent once that the manifest names twice', () => {
        agent('p/a', 'description: d');
        manifest({ agents: ['./a.md', './a.md'] });
        expect(ids()).toEqual(['p:a']);
    });

    it('reads the description, prompt, model and turns', () => {
        x('model: opus\nmaxTurns: 3');
        agent('p/agents/y', 'model: inherit\nmaxTurns: many');
        expect(found()).toMatchObject([
            {
                description: 'd',
                prompt: 'Body\n',
                model: 'opus',
                steps: 3,
            },
            { id: 'p:y' },
        ]);
        expect(found()[1]).not.toHaveProperty('model');
        expect(found()[1]).not.toHaveProperty('steps');
    });

    it.each([
        ['tools: Read, Grep', ['read', 'grep']],
        ['tools: Read Glob', ['read', 'glob']],
        ['tools: [Read, WebFetch, WebSearch]', 'read webfetch websearch'],
        ['tools: Write', ['edit']],
        ['tools: Edit', ['edit']],
        ['tools: Bash', ['shell']],
        ['tools: Bash(*), Skill', ['shell', 'skill']],
        ['tools: Agent', ['subagent']],
        ['tools: Task', ['subagent']],
        ['tools: "*"', ACTIONS],
        ['tools: *', ACTIONS],
        ['model: opus', ACTIONS],
        // An empty list, or something else than names, leaves nothing.
        ['tools: []', []],
        ['tools:', []],
        ['tools: 5', []],
        ['tools: {a: Read}', []],
        ['tools: mcp__plugin_p_srv__hello', ['execute', 'p_srv_hello']],
        ['tools: mcp__plugin_p_srv', ['execute', 'p_srv_hello', 'p_srv_other']],
        [
            'tools: mcp__plugin_p_srv__*',
            ['execute', 'p_srv_hello', 'p_srv_other'],
        ],
        // Only the whole server can be meant by a star.
        ['tools: mcp__plugin_p_srv__he*', []],
        ['tools: "mcp__*"', []],
        // These do more in opencode, such as start a session that has every tool.
        ['tools: CronCreate, SendMessage, EnterWorktree', []],
        ['tools: [Read, Bash]\ndisallowedTools: [Bash]', ['read']],
        ['tools: Write, Read\ndisallowedTools: Edit', ['read']],
        ['tools: Read\ndisallowedTools: "*"', []],
        // Text that YAML rejects.
        ['model: a: b\ntools:\n  - Read', ['read']],
        ['model: a: b\ntools: [Read, Grep]', ['read', 'grep']],
        ['tools: Bash\ntools: Read', ['read']],
    ])('allows with %j only what it names', (frontmatter, expected) => {
        x(frontmatter);
        const names =
            typeof expected === 'string' ? expected.split(' ') : expected;
        expect(allowed().sort()).toEqual([...names].sort());
    });

    it.each([
        ['Bash', ['shell']],
        ['[Write]', ['edit']],
        ['WebFetch, WebSearch', ['webfetch', 'websearch']],
        // Claude Code takes the whole tool away, too.
        ['Bash(rm *)', ['shell']],
        ['Agent(x)', ['subagent', ...DELEGATION]],
        ['mcp__plugin_p_srv__hello', ['p_srv_hello']],
        ['mcp__plugin_p_srv__he*', ['p_srv_hello']],
        ['mcp__plugin_p_srv__hello(x)', ['p_srv_hello']],
        ['mcp__plugin_p_srv(x)', ['p_srv_hello', 'p_srv_other']],
        ['mcp__plugin_p_srv__*(x)', ['p_srv_hello', 'p_srv_other']],
        ['"*(x)"', ACTIONS],
        ['SendMessage', ['opencode_session_prompt']],
        ['CronCreate(x)', ['automation_create', 'automation_update']],
        ['CronDelete', ['automation_delete']],
        ['CronList', ['automation_list']],
        ['ReadMcpResourceTool', ['opencode_read_mcp_resource']],
        ['ListMcpResourcesTool', ['opencode_list_mcp_resources']],
        ['EnterWorktree', ['opencode_worktree_create']],
        ['ExitWorktree', ['opencode_worktree_remove']],
        ['mcp__plugin_p_srv', ['p_srv_hello', 'p_srv_other']],
        ['"mcp__*"', ['p_srv_hello', 'p_srv_other']],
        ['Nope', []],
        ['', []],
    ])('takes away what disallowedTools: %s names', (names, expected) => {
        for (const broken of ['', 'model: a: b\n']) {
            x(`${broken}disallowedTools: ${names}`);
            expect(ACTIONS.filter((action) => !may(action)).sort()).toEqual(
                [...expected].sort(),
            );
        }
    });

    it.each([
        ['tools: [Read', 'its frontmatter cannot be read'],
        ['tools: {a\ndisallowedTools: Bash', 'its frontmatter cannot be read'],
        ['disallowedTools: {Bash: true}', 'its disallowedTools is not a list'],
        ['disallowedTools: [[Bash]]', 'its disallowedTools is not a list'],
        ['disallowedTools: !!set {Bash}', 'its disallowedTools is not a list'],
    ])(
        'skips an agent whose limits it cannot read: %j',
        (frontmatter, reason) => {
            x(frontmatter);
            expect(ids()).toEqual([]);
            expect(skipped()['p:x']).toContain(reason);
        },
    );

    it.each([
        '---\ntools: Read\nBody',
        '---yaml\ntools: Read\n---\nBody',
        '\n---\ntools: Read\n---\nBody',
        '---\rtools: Read\r---\rBody',
    ])('skips an agent that may have frontmatter: %j', (text) => {
        home.write('p/agents/x.md', text);
        expect(skipped()['p:x']).toContain('its frontmatter cannot be read');
    });

    it.each([
        '---\u00a0\ntools: Read\n---\u00a0\nBody',
        '---\u2003\r\ntools: Read\r\n---\t\r\nBody',
        '\ufeff---\ntools: Read\n---',
    ])('takes any white space after a fence: %j', (text) => {
        home.write('p/agents/x.md', text);
        expect(allowed()).toEqual(['read']);
    });

    it('follows a merge key', () => {
        x('base: &b\n  disallowedTools: Bash\n<<: *b');
        expect(may('shell')).toBe(false);
    });

    it('skips one with a quoted merge key', () => {
        x('base: &b\n  disallowedTools: Bash\n"<<": *b');
        expect(skipped()['p:x']).toContain('its frontmatter cannot be read');
    });

    it.each([
        'base: &b\n  disallowedTools: Bash\n<<: *b',
        '<<: {disallowedTools: Bash}',
        'base: &b Bash\ndisallowedTools: *b',
        'base:\n  - &b Bash\ndisallowedTools: *b',
        '? disallowedTools\n: Bash',
        'disallowedTools: !!str Bash',
        'disallowedTools:\n  !!str Bash',
        '!!str disallowedTools: Bash',
        '! disallowedTools: Bash',
        'disallowedTools: ! Bash',
        String.raw`"disallowed\x54ools": Bash`,
    ])('skips one it would have to repair, and reads otherwise: %j', (rest) => {
        x(rest);
        expect(may('shell')).toBe(false);
        x(`model: a: b\n${rest}`);
        expect(skipped()['p:x']).toContain('its frontmatter cannot be read');
    });

    it('allows a part of the shell', () => {
        x('tools: Bash(git *), Bash(npm run test:*), Bash(ls)');
        for (const command of ['git status', 'git', 'npm run test x', 'ls'])
            expect(may('shell', command)).toBe(true);
        for (const command of ['gitk', 'npm run', 'ls -a', 'rm x', '*'])
            expect(may('shell', command)).toBe(false);
        expect(notes()).toEqual([]);
    });

    it('allows a folder, a domain, a skill and an agent', () => {
        x(
            'tools: Read(./src/**), WebFetch(domain:a.com), Skill(p:s), Agent(p:y, Explore, general-purpose)',
        );
        expect(may('read', 'src/a/b')).toBe(true);
        expect(may('read', 'srcs/a')).toBe(false);
        expect(may('webfetch', 'https://a.com')).toBe(true);
        expect(may('webfetch', 'https://a.com/x')).toBe(true);
        expect(may('webfetch', 'https://a.com.evil.org/')).toBe(false);
        expect(may('webfetch', 'https://a.com@evil.org/')).toBe(false);
        expect(may('skill', 'p:s')).toBe(true);
        expect(may('skill', 'p:t')).toBe(false);
        for (const id of ['p:y', 'explore', 'general'])
            expect(may('subagent', id)).toBe(true);
        expect(may('subagent', 'build')).toBe(false);
        expect(notes()).toEqual([]);
    });

    it.each([
        'Read(src/*)',
        'Read(~/x/**)',
        'Edit(../x/**)',
        'Read(//etc/**)',
        'Bash(ls ?)',
        String.raw`Bash(echo \*)`,
        'WebFetch(domain:*.a.com)',
        'WebFetch(https://a.com)',
        'Grep(x)',
        'Agent(p*)',
        'Bash()',
    ])('leaves out %s, which has no counterpart, and says so', (name) => {
        x(`tools: ['${name}']`);
        expect(allowed()).toEqual([]);
        expect(notes()).toEqual([expect.stringContaining(name)]);
    });

    it('reports a name it does not know, once, and not one without a counterpart', () => {
        x(
            'tools: Read, Nope, read, TodoWrite, LS, AskUserQuestion, mcp__github__a\ndisallowedTools: Nope, Bosh',
        );
        expect(allowed()).toEqual(['read']);
        expect(notes()).toEqual([
            'unknown tool "Nope"',
            'unknown tool "read"',
            'no MCP server for "mcp__github__a"',
            'unknown tool "Bosh"',
        ]);
    });

    it.each(['p:srv', 'p_srv'])(
        "holds for a server in the place of the plugin's: %s",
        (name) => {
            const can = (limits: string, action = 'p_srv_hello') => {
                x(limits);
                const { plugins } = home.discover();
                const [agent] = withLimits(withoutTaken(plugins, [name]), [
                    name,
                ]).flatMap(({ agents }) => agents);
                return !isDenied(agent?.limits ?? [], action, ['x']);
            };
            for (const own of ['mcp__plugin_p_srv', 'mcp__p_srv']) {
                expect(can(`tools: ${own}__hello`)).toBe(true);
                expect(can(`tools: ${own}__hello`, 'p_srv_other')).toBe(false);
                expect(can(`disallowedTools: ${own}`)).toBe(false);
            }
        },
    );

    it("translates the tools of the user's own servers", () => {
        x('tools: mcp__github__search, mcp__my_docs');
        const servers = ['github', 'my docs', 'my_docs_old'];
        const can = (action: string) => may(action, 'x', servers);
        expect(can('github_search')).toBe(true);
        expect(can('github_delete')).toBe(false);
        expect(can('my_docs_find')).toBe(true);
        // A tool of another server, whose name goes on where the first one ends.
        expect(can('my_docs_old_find')).toBe(false);
        expect(notes(servers)).toEqual([]);
    });

    it.each([
        ['opencode', 'opencode_session_create'],
        ['opencode_session', 'opencode_session_create'],
        ['opencode.session', 'opencode_session_create'],
        ['automation', 'automation_create'],
        ['machine', 'machine_forward'],
        ['browser', 'browser_tabs_open'],
        ['browser_tabs', 'browser_tabs_open'],
        ['generate', 'generate_image'],
        ['console', 'console_watch_events'],
        ['console_watch', 'console_watch_events'],
    ])(
        "never takes opencode's own tools for those of a server %s",
        (server, tool) => {
            const name = `mcp__${server.replace('.', '_')}`;
            for (const wanted of [
                name,
                `${name}__*`,
                `${name}__${tool.split('_').at(-1)}`,
            ]) {
                x(`tools: ${wanted}`);
                expect(may(tool, 'x', [server]), wanted).toBe(false);
                expect(notes([server])).toEqual([
                    expect.stringContaining('opencode has tools of its own'),
                ]);
            }
        },
    );

    it('allows a server whose name only looks like one of opencode', () => {
        x('tools: mcp__opencoder');
        expect(may('opencoder_x', 'x', ['opencoder'])).toBe(true);
    });

    it('allows no server of another plugin, unless the user configured it', () => {
        home.claude({
            'p@m': [{ scope: 'user', installPath: home.at('p') }],
            'q@m': [{ scope: 'user', installPath: home.at('q') }],
        });
        home.write('q/.mcp.json', { mcpServers: { srv: run } });
        x('tools: mcp__plugin_q_srv, mcp__q_srv');
        expect(may('q_srv_hello')).toBe(false);
        expect(may('q_srv_hello', 'x', ['q:srv'])).toBe(true);
        x('disallowedTools: "mcp__*"');
        expect(may('q_srv_hello')).toBe(false);
    });

    it("keeps opencode's rules for folders outside the project and .env files", () => {
        x('tools: Read, Bash');
        const [found_] = found();
        expect(found_?.limits).toContainEqual({
            action: 'read',
            resource: '*.env',
            effect: 'ask',
        });
        expect(may('external_directory', '/etc/*')).toBe(true);
    });

    it('knows a tool that is denied whatever it is used for', () => {
        x('tools: Bash(git *), mcp__plugin_p_srv__hello');
        const limits = found()[0]?.limits ?? [];
        expect(isToolDenied(limits, 'shell')).toBe(false);
        expect(isToolDenied(limits, 'execute')).toBe(false);
        expect(isToolDenied(limits, 'p_srv_hello')).toBe(false);
        expect(isToolDenied(limits, 'p_srv_other')).toBe(true);
        expect(isToolDenied(limits, 'opencode_session_create')).toBe(true);
    });

    it('allows and disallows notebooks alone', () => {
        x('tools: NotebookEdit');
        expect(may('edit', 'a.ipynb')).toBe(true);
        expect(may('edit', 'a.ts')).toBe(false);
        x('disallowedTools: NotebookEdit');
        expect(may('edit', 'a.ipynb')).toBe(false);
        expect(may('edit', 'a.ts')).toBe(true);
    });

    it('adds no agent of a plugin that only the repository enables', () => {
        x('tools: Read');
        const settings = { enabledPlugins: { 'p@m': true } };
        home.write('home/.claude/settings.json', {
            enabledPlugins: { 'p@m': false },
        }).write('project/.claude/settings.json', settings);
        expect(ids()).toEqual([]);
        home.write('home/.claude/settings.json', settings);
        expect(ids()).toEqual(['p:x']);
    });

    it('adds none with agents: false', () => {
        x('tools: Read');
        agent('p/agents/y', 'disallowedTools: 5');
        const { plugins, off } = home.discover({ agents: false });
        expect(plugins).toMatchObject([{ agents: [], skippedAgents: [] }]);
        expect(off).toMatchObject([
            { agents: [{ id: 'p:x' }], skippedAgents: [{ id: 'p:y' }] },
        ]);
    });

    it('still knows the agents of an installed plugin that is off', () => {
        x('tools: Read');
        agent('p/agents/y', 'disallowedTools: 5');
        home.write('p/skills/s/SKILL.md', 'Body');
        const off = (options: Partial<Options> = {}) => {
            const { plugins, off } = home.discover(options);
            expect(plugins).toEqual([]);
            expect(off).toMatchObject([
                {
                    skills: [],
                    mcpServers: [],
                    agents: [{ id: 'p:x' }],
                    skippedAgents: [{ id: 'p:y' }],
                },
            ]);
        };
        expect(home.discover().off).toEqual([]);
        off({ disable: ['p'] });
        off({ claude: false });
        const user = 'home/.claude/settings.json';
        const project = 'project/.claude/settings.json';
        const managed = 'managed/managed-settings.json';
        const set = (value: boolean) => ({ enabledPlugins: { 'p@m': value } });
        home.write(project, set(false));
        off();
        home.write(project, {}).write(managed, set(false));
        off();
        home.write(managed, {}).write(user, set(false));
        off();
        home.write(user, {});
        off();
        home.write(user, '{ broken');
        off();
        home.claude({
            'p@m': [
                {
                    scope: 'project',
                    projectPath: home.at('elsewhere'),
                    installPath: home.at('p'),
                },
            ],
        });
        off();
        // Not installed, so there is nothing to hold.
        home.claude({}).write(project, set(true));
        expect(home.discover().off).toEqual([]);
    });

    it('no longer lists agents as not carried over', () => {
        x('tools: Read');
        expect(home.discover().plugins[0]?.notCarriedOver).toEqual([]);
    });
});

it('still knows the agents of the copy of a plugin that stays out', () => {
    home.claude({ 'p@m': [{ scope: 'user', installPath: home.at('p') }] });
    home.copilot(
        [{ name: 'p', marketplace: 'm', cache_path: home.at('copy') }],
        { enabledPlugins: { 'p@m': true } },
    );
    agent('p/agents/x', 'description: d');
    agent('copy/agents/y', 'description: d');
    expect(ids()).toEqual(['p:x']);
    expect(home.discover().off).toMatchObject([{ agents: [{ id: 'p:y' }] }]);
});

describe('Copilot CLI', () => {
    beforeEach(() => {
        home.copilot(
            [{ name: 'p', marketplace: 'm', cache_path: home.at('p') }],
            { enabledPlugins: { 'p@m': true } },
        );
        home.write('p/.mcp.json', { mcpServers: { srv: run } });
    });
    const x = (frontmatter: string) =>
        agent('p/agents/x', `description: d\n${frontmatter}`);

    it('names an agent after its file, without .agent', () => {
        agent('p/agents/a', 'name: other\ndescription: d');
        agent('p/agents/b.agent', 'description: d');
        agent('p/agents/sub/deep', 'description: d');
        expect(ids()).toEqual(['p:a', 'p:b']);
    });

    it('still knows the agents of an installed plugin that is off', () => {
        x('tools: Read');
        const off = (options: Partial<Options> = {}) => {
            const { plugins, off } = home.discover(options);
            expect(plugins).toEqual([]);
            expect(off).toMatchObject([
                { mcpServers: [], agents: [{ id: 'p:x' }] },
            ]);
        };
        off({ copilot: false });
        off({ disable: ['p'] });
        const user = 'home/.copilot/settings.json';
        const project = 'project/.github/copilot/settings.json';
        const set = (value: boolean) => ({ enabledPlugins: { 'p@m': value } });
        home.write(project, set(false));
        off();
        home.write(project, {}).write(user, set(false));
        off();
        home.write(user, '{ broken');
        off();
    });

    it('takes x.agent.md over x.md', () => {
        agent('p/agents/x.agent', 'description: d\ntools: Read');
        x('tools: Bash');
        expect(ids()).toEqual(['p:x']);
        expect(may('shell')).toBe(false);
    });

    it("lets the manifest's files and folders replace the default one", () => {
        agent('p/agents/a', 'description: d');
        agent('p/extra/one', 'description: d');
        agent('p/two', 'description: d');
        home.write('p/plugin.json', { agents: ['./extra', './two.md'] });
        expect(ids()).toEqual(['p:one', 'p:two']);
    });

    it('finds the agents of an Agent Plugins package in the Copilot folder', () => {
        home.write('p/plugin.json', {
            $schema:
                'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
            name: 'p',
        });
        agent('p/agents/a', 'description: d');
        agent('p/com.github.copilot/agents/b.agent', 'description: d');
        expect(ids()).toEqual(['p:b']);
    });

    it.each([
        ['name: x', 'it has no description'],
        ['description: [a]', 'it has no description'],
        ['description: a: b', 'its frontmatter cannot be read'],
        ['description: d\nname: 5', 'its name is not a text'],
        ['description: d\ntools: 5', 'its tools are not a list of names'],
        ['description: d\ntools:', 'its tools are not a list of names'],
        ['description: d\ntools: [[a]]', 'its tools are not a list of names'],
    ])('skips one Copilot CLI does not load: %j', (frontmatter, reason) => {
        agent('p/agents/x', frontmatter);
        expect(ids()).toEqual([]);
        expect(skipped()['p:x']).toContain(reason);
    });

    it.each([
        ['tools: [read, SEARCH]', ['read', 'glob', 'grep']],
        ['tools: "view, Grep"', ['read', 'grep']],
        ['tools: [edit]', ['edit']],
        ['tools: [create]', ['edit']],
        ['tools: [execute]', ['shell']],
        ['tools: [agent, web]', ['subagent', 'webfetch', 'websearch']],
        ['tools: [srv/hello]', ['execute', 'p_srv_hello']],
        ['tools: [srv-hello]', ['execute', 'p_srv_hello']],
        ['tools: [srv/*]', ['execute', 'p_srv_hello', 'p_srv_other']],
        ['tools: []', []],
        ['tools: [Nope]', []],
        // Copilot CLI splits a text at commas only.
        ['tools: Read Grep', []],
    ])(
        'allows with %j only what it names, and skills',
        (frontmatter, expected) => {
            x(frontmatter);
            expect(allowed().sort()).toEqual([...expected, 'skill'].sort());
        },
    );

    it('allows everything with a star', () => {
        x('tools: ["*"]');
        expect(allowed()).toEqual(ACTIONS);
    });

    it('allows a part of the shell, and obeys disallowedTools', () => {
        x('tools: [Bash(git *), read]\ndisallowedTools: [Read, Skill]');
        expect(may('shell', 'git status')).toBe(true);
        expect(may('shell', 'ls')).toBe(false);
        expect(may('read')).toBe(false);
        expect(may('skill')).toBe(false);
    });

    it('denies a server under either of its names', () => {
        for (const name of ['srv/hello', 'mcp__srv__hello']) {
            x(`disallowedTools: ${name}`);
            expect(may('p_srv_hello')).toBe(false);
            expect(may('p_srv_other')).toBe(true);
        }
    });
});
