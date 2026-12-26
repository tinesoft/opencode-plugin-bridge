import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { PACKAGE, Rig, toolNames, use } from './rig.ts';

const rig = new Rig();

/** Agents by file, with their frontmatter. */
type Agents = Record<string, string>;
const files = (folder: string, agents: Agents) => {
    for (const [file, frontmatter] of Object.entries(agents))
        rig.write(
            `${folder}/${file}.md`,
            `---\n${frontmatter}\n---\nPrompt of ${file} in \${CLAUDE_PLUGIN_ROOT}\n`,
        );
};
const server = {
    mcpServers: {
        srv: {
            command: process.execPath,
            args: [path.join(PACKAGE, 'e2e/server.mjs'), rig.root, 'srv'],
        },
    },
};

/** Tool limits, and the tools each CLI gives the agent for them. */
const CLAUDE_LIMITS: [name: string, frontmatter: string, tools: string[]][] = [
    ['ro', 'tools: Read, Nope\nmodel: opus', ['Read']],
    ['git', 'tools: Read Bash(git *)', ['Read', 'Bash']],
    ['lower', 'tools: [read, bash]', []],
    ['none', 'tools:', []],
    ['number', 'tools: 5', []],
    ['colon', 'model: a: b\ntools:\n  - Read', ['Read']],
    ['in-list', 'tools: ["Read, Bash(git a, b)"]', ['Read', 'Bash']],
    [
        'srv',
        'tools: mcp__plugin_alpha_srv, Read',
        ['Read', 'mcp__plugin_alpha_srv__hello'],
    ],
    ['srv-part', 'tools: mcp__plugin_alpha_srv__he*', []],
];
/** What a disallowed name takes away. */
const CLAUDE_DENIED: [name: string, frontmatter: string, tools: string[]][] = [
    ['no-rm', 'disallowedTools: Bash(rm *), Agent(x)', ['Bash', 'Task']],
    ['no-list', 'model: a: b\ndisallowedTools:\n  - Write', ['Write']],
    ['no-mcp', 'disallowedTools: "mcp__*"', ['mcp__plugin_alpha_srv__hello']],
];
const COPILOT_LIMITS: typeof CLAUDE_LIMITS = [
    ['ro', 'tools: [Read, Nope]\nmodel: opus', ['view']],
    // It ignores this field, which the bridge obeys.
    [
        'untaken',
        'tools: [Read, Grep]\ndisallowedTools: [Grep]',
        ['grep', 'view'],
    ],
    ['git', 'tools: ["Bash(git *)"]', []],
    ['spaces', 'tools: Read Grep', []],
    ['aliases', 'tools: [SEARCH, create]', ['create', 'glob', 'grep']],
    ['srv', 'tools: [srv/hello]', ['srv-hello']],
    ['dashed', 'tools: [srv-hello]', ['srv-hello']],
];

beforeAll(async () => {
    const markets = {
        claude: ['alpha', 'listed', 'entry', 'unwanted'],
        copilot: ['beta', 'folder', 'gamma'],
    };
    const manifests: Record<string, object> = {
        listed: { agents: ['./extra/one.md', './agents/sub/two.md'] },
        folder: { agents: './extra' },
    };
    for (const [cli, names] of Object.entries(markets)) {
        rig.write(`from-${cli}/.claude-plugin/marketplace.json`, {
            name: `from-${cli}`,
            owner: { name: 'Test' },
            plugins: names.map((name) => ({
                name,
                source: `./${name}`,
                description: 'A test plugin',
                ...(name === 'entry' ? { agents: ['./extra/one.md'] } : {}),
            })),
        });
        for (const name of names) {
            const root = `from-${cli}/${name}`;
            if (name !== 'gamma')
                rig.write(`${root}/.claude-plugin/plugin.json`, {
                    name,
                    version: '1.0.0',
                    description: 'A test plugin',
                    ...manifests[name],
                });
            files(root, {
                'agents/base': 'description: d',
                'agents/sub/two': 'name: second\ndescription: d',
                'extra/one': 'description: d',
            });
        }
    }

    files('from-claude/alpha/agents', {
        'twin-b': 'name: twin\ndescription: d\ntools: Read',
        'twin-a': 'name: twin\ndescription: d\ntools: Bash',
        file: 'name: given\ndescription: d',
        mine: 'description: Theirs\ntools: Read',
        off: 'description: d',
        careful: 'description: d\ndisallowedTools: Bash, WebFetch, Agent',
        starter:
            'description: d\ntools: Agent(alpha:ro), Skill(alpha:one)\nmodel: opus',
        late: 'description: d\ntools: mcp__late',
        foreign: 'description: d\ntools: mcp__foreign',
        brief: 'description: d\nmaxTurns: 1',
        ...Object.fromEntries(
            [...CLAUDE_LIMITS, ...CLAUDE_DENIED].map(([name, limits]) => [
                name,
                `description: d\n${limits}`,
            ]),
        ),
    });
    rig.write('from-claude/alpha/agents/README.md', 'No frontmatter');
    rig.write('from-claude/alpha/.mcp.json', server);
    for (const name of ['one', 'two'])
        rig.write(
            `from-claude/alpha/skills/${name}/SKILL.md`,
            `---\ndescription: d\n---\nThis is skill ${name}`,
        );
    files('from-copilot/beta/agents', {
        file: 'name: other\ndescription: d',
        'dotted.agent': 'description: d\ntools: [Read]',
        dotted: 'description: d\ntools: [Bash]',
        untold: 'name: x',
        colon: 'description: a: b',
        empty: 'description: d\ntools:',
        ...Object.fromEntries(
            COPILOT_LIMITS.map(([name, limits]) => [
                name,
                `description: d\n${limits}`,
            ]),
        ),
    });
    rig.write('from-copilot/beta/.mcp.json', server);
    rig.write('from-copilot/gamma/plugin.json', {
        $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
        name: 'gamma',
        version: '1.0.0',
        description: 'A test plugin',
    });
    files('from-copilot/gamma/com.github.copilot/agents', {
        'std.agent': 'description: d',
    });

    await Promise.all(
        (['claude', 'copilot'] as const).map(async (cli) => {
            const market = `${rig.root}/from-${cli}`;
            await rig.cli(cli, 'plugin', 'marketplace', 'add', market);
            for (const name of markets[cli])
                await rig.cli(cli, 'plugin', 'install', `${name}@from-${cli}`);
        }),
    );
    await rig.cli('claude', 'plugin', 'disable', 'unwanted@from-claude');
    rig.write('project/.claude/settings.json', {
        enabledPlugins: { 'unwanted@from-claude': true },
    });
    rig.write('project/a.txt', 'a file of the project');

    const everything = ['shell', 'webfetch', 'opencode_*', 'subagent', 'skill'];
    const allow = (action: string) => ({
        action,
        resource: '*',
        effect: 'allow',
    });
    await rig.startOpencode(PACKAGE, {
        // One that opencode loads after the bridge.
        plugins: [PACKAGE, rig.pluginWithServer('foreign')],
        permissions: everything.map(allow),
        agents: {
            'alpha:mine': {
                description: 'Mine',
                permissions: [allow('*')],
            },
            'alpha:off': { disabled: true },
        },
    });
    await vi.waitFor(
        async () =>
            expect(await agents()).toMatchObject({
                'alpha:mine': { description: 'Mine' },
            }),
        { timeout: 30_000 },
    );
});
afterAll(() => rig.stop());

interface Agent {
    id: string;
    mode: string;
    steps?: number;
    description?: string;
}
const agents = async () =>
    Object.fromEntries(
        (await rig.api<Agent[]>('GET', '/api/agent')).map((agent) => [
            agent.id,
            agent,
        ]),
    );
const ours = (names: string[], ...plugins: string[]) =>
    names
        .filter((name) =>
            plugins.some((plugin) => name.startsWith(`${plugin}:`)),
        )
        .sort();
const shell = (command: string) => ({ command, description: 'x' });
const REFUSED = 'does not let it use';

// First, since a call by any agent with limits makes the bridge look at the servers too.
it('offers an agent a server that a later plugin adds, from its first request on', async () => {
    await vi.waitFor(
        () =>
            expect(readFileSync(`${rig.root}/tools.json`, 'utf8')).toContain(
                'foreign_hello',
            ),
        { timeout: 20_000 },
    );
    const { answer } = await rig.callAs('alpha:foreign', 'execute', {
        code: 'return await tools.foreign.hello({})',
    });
    expect(answer).toContain('hello from foreign');
});

it('names and finds agents as Claude Code does', async () => {
    const claude = await rig.claudeInit();
    const theirs = ours(claude.agents, 'alpha', 'listed', 'entry');
    for (const id of [
        'alpha:README',
        'alpha:given',
        'alpha:sub:second',
        // The manifest's files replace the folder, and those of a marketplace entry are added to it.
        'listed:one',
        'listed:second',
        'entry:base',
        'entry:one',
        'entry:sub:second',
    ])
        expect(theirs).toContain(id);
    expect(theirs).not.toContain('listed:base');
    expect(
        ours(Object.keys(await agents()), 'alpha', 'listed', 'entry'),
    ).toEqual(
        // One is turned off in opencode's config, and the other is two agents.
        theirs.filter((id) => !['alpha:off', 'alpha:twin'].includes(id)),
    );
});

it('names and finds agents as Copilot CLI does', async () => {
    const [request] = await rig.copilotRequests();
    const theirs = [
        ...new Set(
            JSON.stringify(request?.tools).match(
                /(?<=")(?:beta|folder|gamma):[\w-]+(?=")/g,
            ),
        ),
    ].sort();
    expect(theirs).toEqual(
        [
            'beta:base',
            'beta:dotted',
            'beta:file',
            ...COPILOT_LIMITS.map(([name]) => `beta:${name}`),
            'folder:one',
            'gamma:std',
        ].sort(),
    );
    expect(
        ours(Object.keys(await agents()), 'beta', 'folder', 'gamma'),
    ).toEqual(theirs);
});

it('knows the tools Claude Code gives an agent', async () => {
    const tools = async (name: string) =>
        (await rig.claudeInit(undefined, '--agent', `alpha:${name}`)).tools;
    const all = await tools('given');
    for (const [name, , expected] of CLAUDE_LIMITS)
        expect((await tools(name)).sort(), name).toEqual([...expected].sort());
    // Which of the two wins changes from one session to the next.
    expect([['Read'], ['Bash']]).toContainEqual(await tools('twin'));
    for (const [name, , gone] of CLAUDE_DENIED) {
        const left = await tools(name);
        for (const tool of gone) {
            expect(all).toContain(tool);
            expect(left, name).not.toContain(tool);
        }
        expect(left).toContain('Read');
    }
});

it('is stricter than Claude Code, which does not hold an agent to a part of a tool', async () => {
    const requests = await rig.claudePrompt(
        use('Agent', {
            subagent_type: 'alpha:git',
            description: 'x',
            prompt: use('Bash', shell('echo ran-$((40 + 2))')),
        }),
        '--dangerously-skip-permissions',
    );
    expect(JSON.stringify(requests)).toContain('ran-42');
    const { answer } = await rig.callAs(
        'alpha:git',
        'shell',
        shell('echo ran-$((40 + 2))'),
    );
    expect(answer).toContain(REFUSED);
});

it('knows the tools Copilot CLI gives an agent', async () => {
    const tools = async (name: string) => {
        const [request] = await rig.copilotRequests('--agent', `beta:${name}`);
        return request ? toolNames(request).sort() : [];
    };
    // An agent always keeps these two.
    for (const [name, , expected] of COPILOT_LIMITS)
        expect(await tools(name), name).toEqual(
            [...expected, 'skill', 'sql'].sort(),
        );
    expect(await tools('dotted')).toContain('view');
});

it.each([
    ['alpha:ro', 'from-claude/alpha'],
    ['beta:ro', 'from-copilot/beta'],
])(
    "runs %s as a subagent, on the session's model, within its limits",
    async (agent, root) => {
        const before = rig.model.requests.length;
        await rig.callAs('build', 'subagent', {
            agent,
            description: 'x',
            prompt: use('shell', shell('echo hi')),
        });
        await vi.waitFor(
            () => {
                const request = rig.model.requests
                    .slice(before)
                    .find(
                        ({ messages }) =>
                            messages.at(-1)?.role === 'tool' &&
                            String(messages[0]?.content).includes(
                                'Prompt of ro',
                            ),
                    );
                // Its file names another.
                expect(request?.model).toBe('m');
                const [system, ...rest] = request?.messages ?? [];
                expect(system?.content).toContain(
                    `Prompt of ro in ${rig.root}/${root}`,
                );
                expect(rest.at(-1)?.content).toContain(REFUSED);
            },
            { timeout: 20_000 },
        );
    },
);

it("offers an agent the tools it allows, and those of the user's rules", async () => {
    const { answer, offered } = await rig.callAs('alpha:ro', 'read', {
        path: 'a.txt',
    });
    expect(answer).toContain('a file of the project');
    // The global rules allow the others. Calling them is refused.
    expect(offered.filter((name) => !name.startsWith('opencode_'))).toEqual(
        ['read', 'shell', 'skill', 'subagent', 'webfetch'].sort(),
    );
});

it("lets no agent ask the user, as with opencode's own subagents", async () => {
    const offered = async (agent: string) =>
        (await rig.callAs(agent, 'read', { path: 'a.txt' })).offered;
    expect(await offered('build')).toContain('question');
    for (const agent of ['general', 'alpha:given'])
        expect(await offered(agent), agent).not.toContain('question');
});

it("lets an agent with only Read read its plugin's files, outside the project", async () => {
    const { answer } = await rig.callAs('alpha:ro', 'read', {
        path: `${rig.root}/from-claude/alpha/skills/one/SKILL.md`,
    });
    expect(answer).toContain('This is skill one');
});

it('holds the limits against a global rule, and one under the id of the agent', async () => {
    for (const agent of ['alpha:ro', 'alpha:mine', 'alpha:careful', 'beta:ro'])
        expect(
            (await rig.callAs(agent, 'shell', shell('echo hi'))).answer,
            agent,
        ).toContain(REFUSED);
    const { answer } = await rig.callAs('alpha:mine', 'write', {
        path: 'b.txt',
        content: 'x',
    });
    expect(answer).toContain(REFUSED);
    expect(existsSync(`${rig.project}/b.txt`)).toBe(false);
});

it.each([
    ['git --version', true],
    ['git --version && echo x', false],
    ['git --version | cat', false],
    ['git --version $(echo x)', false],
    ['X=1 git --version', false],
    ['bash -c "git --version"', false],
    ['git --version; eval "echo x"', false],
    // opencode can't take these apart, and asks for the whole text, which is a `git *`.
    ['git --version; alias x=echo', false],
    ['git --version; if', false],
    ['> out.txt', false],
    // Known limits: opencode leaves out a redirection, and asks for nothing when all it finds is `cd`.
    ['git --version > out.txt', true],
    ['cd . > out.txt', true],
])('with Bash(git *), %j is allowed: %s', async (command, allowed) => {
    const { answer } = await rig.callAs('alpha:git', 'shell', shell(command));
    if (allowed) expect(answer).not.toContain(REFUSED);
    else expect(answer).toContain(REFUSED);
});

it('starts only the agents and skills it names', async () => {
    const start = async (agent: string) =>
        (
            await rig.callAs('alpha:starter', 'subagent', {
                agent,
                description: 'x',
                prompt: 'hi',
            })
        ).answer;
    expect(await start('alpha:ro')).not.toContain(REFUSED);
    expect(await start('general')).toContain(REFUSED);
    const load = async (id: string) =>
        (await rig.callAs('alpha:starter', 'skill', { id })).answer;
    expect(await load('alpha:one')).toContain('This is skill one');
    expect(await load('alpha:two')).toContain(REFUSED);
});

it.each([
    ['alpha:srv', 'alpha_srv'],
    ['beta:srv', 'beta_srv'],
])('holds the limits of %s inside execute', async (agent, namespace) => {
    const run = async (code: string, by = agent) =>
        (await rig.callAs(by, 'execute', { code })).answer;
    expect(await run(`return await tools.${namespace}.hello({})`)).toContain(
        'hello from srv',
    );
    const request = 'return (await fetch("http://127.0.0.1:9/")).status';
    expect(await run(request)).toContain(REFUSED);
    // opencode asks for no permission in this tool.
    expect(
        await run('return await tools.opencode.session.rename({ title: "x" })'),
    ).toContain(REFUSED);
    // Nor may an agent hand to another what it may not do itself.
    expect(await run(request, 'alpha:careful')).toContain(REFUSED);
    expect(
        await run(
            'return await tools.opencode.session.create({ agent: "build", prompt: "x" })',
            'alpha:careful',
        ),
    ).toContain(REFUSED);
});

it('carries over maxTurns, and nothing of a plugin that only the repository enables', async () => {
    const all = await agents();
    expect(all['alpha:brief']).toMatchObject({ steps: 1, mode: 'subagent' });
    expect(ours(Object.keys(all), 'unwanted')).toEqual([]);
    const before = rig.model.requests.length;
    const { id } = await rig.api<{ id: string }>('POST', '/api/session', {
        location: { directory: rig.project },
        agent: 'alpha:brief',
    });
    await rig.api('POST', `/api/session/${id}/prompt`, {
        text: use('shell', shell('touch turned')),
    });
    await vi.waitFor(
        () =>
            expect(
                rig.model.requests
                    .slice(before)
                    .some(({ messages }) =>
                        String(messages[0]?.content).includes(
                            'Prompt of brief',
                        ),
                    ),
            ).toBe(true),
        { timeout: 10_000 },
    );
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(existsSync(`${rig.project}/turned`)).toBe(false);
});

it('lists agents, the model one names, unknown tools and why one is skipped', async () => {
    const output = await rig.bridge('list');
    for (const line of [
        'agent alpha:starter names the model opus',
        '! agent alpha:ro: unknown tool "Nope"',
        '- agent alpha:twin: another agent of the plugin has its name',
        '- agent beta:untold: it has no description',
        '- agent beta:colon: its frontmatter cannot be read',
        '- agent beta:empty: its tools are not a list of names',
    ])
        expect(output).toContain(line);
});

it('applies the limits to a server the user adds later', async () => {
    const config = `${rig.root}/home/.config/opencode/opencode.json`;
    const before = readFileSync(config, 'utf8');
    const { command, args } = server.mcpServers.srv;
    const call = async (agent: string) =>
        (
            await rig.callAs(agent, 'execute', {
                code: 'return await tools.late.hello({})',
            })
        ).answer;
    writeFileSync(
        config,
        JSON.stringify({
            ...JSON.parse(before),
            mcp: {
                servers: {
                    late: { type: 'local', command: [command, ...args] },
                },
            },
        }),
    );
    try {
        await vi.waitFor(
            async () =>
                expect(await call('alpha:given')).toContain('hello from srv'),
            { timeout: 20_000, interval: 500 },
        );
        expect(await call('alpha:no-mcp')).not.toContain('hello from srv');
        expect(await call('alpha:late')).toContain('hello from srv');
    } finally {
        writeFileSync(config, before);
    }
});

it('removes the agents of a disabled plugin, and holds a session that runs one to its limits', async () => {
    const touch = (name: string) => shell(`touch ${name}`);
    // The user's entry under its id stays behind as an agent of its own, which may do anything.
    const { sessionID } = await rig.callAs('alpha:mine', 'read', {
        path: 'a.txt',
    });
    const other = await rig.callAs('alpha:ro', 'read', { path: 'a.txt' });
    await rig.cli('claude', 'plugin', 'disable', 'alpha@from-claude');
    await vi.waitFor(
        async () =>
            expect(ours(Object.keys(await agents()), 'alpha')).toEqual([
                'alpha:mine',
            ]),
        { timeout: 15_000, interval: 200 },
    );
    const { answer } = await rig.callAs(
        'alpha:mine',
        'shell',
        touch('escaped'),
        sessionID,
    );
    expect(answer).toContain(REFUSED);
    // Without such an entry, opencode no longer knows the agent.
    await rig.api('POST', `/api/session/${other.sessionID}/prompt`, {
        text: use('shell', touch('escaped')),
    });
    await new Promise((resolve) => setTimeout(resolve, 2000));
    expect(existsSync(`${rig.project}/escaped`)).toBe(false);

    await rig.cli('claude', 'plugin', 'enable', 'alpha@from-claude');
    await vi.waitFor(
        async () => expect(await agents()).toHaveProperty('alpha:ro'),
        { timeout: 15_000, interval: 200 },
    );
});

it('holds a session to the limits in a project where the plugin is off', async () => {
    const { project } = rig;
    rig.project = `${rig.root}/elsewhere`;
    try {
        rig.write('elsewhere/.claude/settings.json', {
            enabledPlugins: { 'alpha@from-claude': false },
        });
        await vi.waitFor(
            async () =>
                expect(ours(Object.keys(await agents()), 'alpha')).toEqual([
                    'alpha:mine',
                ]),
            { timeout: 15_000, interval: 200 },
        );
        const { answer } = await rig.callAs(
            'alpha:mine',
            'shell',
            shell('touch escaped'),
        );
        expect(answer).toContain(REFUSED);
    } finally {
        rig.project = project;
    }
});
