import {
    existsSync,
    mkdirSync,
    readFileSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { RESERVED } from '../src/agents.ts';
import { PACKAGE, Rig } from './rig.ts';

// Every way around an agent's tool limits, with rules of the user that allow everything.

const REFUSED = 'does not let it use';
const ALL = { action: '*', resource: '*', effect: 'allow' };
/** The shell and others are no part of what `execute` offers. */
const NOT_IN_CODE = /Unknown tool/;
const shell = (command: string) => ({ command, description: 'x' });

const write = (rig: Rig, plugin: string, agents: Record<string, string>) => {
    rig.write(`market/${plugin}/.claude-plugin/plugin.json`, {
        name: plugin,
        version: '1.0.0',
        description: 'A test plugin',
    });
    for (const [name, frontmatter] of Object.entries(agents))
        rig.write(
            `market/${plugin}/agents/${name}.md`,
            `---\ndescription: d\n${frontmatter}\n---\nPrompt\n`,
        );
};
const install = async (rig: Rig, ...plugins: string[]) => {
    rig.write('market/.claude-plugin/marketplace.json', {
        name: 'market',
        owner: { name: 'Test' },
        plugins: plugins.map((name) => ({
            name,
            source: `./${name}`,
            description: 'A test plugin',
        })),
    });
    const market = `${rig.root}/market`;
    await rig.cli('claude', 'plugin', 'marketplace', 'add', market);
    for (const name of plugins)
        await rig.cli('claude', 'plugin', 'install', `${name}@market`);
};
const ids = async (rig: Rig) =>
    (await rig.api<{ id: string }[]>('GET', '/api/agent')).map(({ id }) => id);

describe('with the plugin on', () => {
    const rig = new Rig();
    const server = (name: string) => ({
        command: process.execPath,
        args: [path.join(PACKAGE, 'e2e/server.mjs'), rig.root, name],
    });
    interface Tool {
        id: string;
        name: string;
        namespace?: string;
    }
    let tools: Tool[] = [];
    const answer = async (agent: string, tool: string, input: object = {}) =>
        (await rig.callAs(agent, tool, input)).answer;

    beforeAll(async () => {
        write(rig, 'alpha', {
            ro: 'tools: Read',
            srv: 'tools: mcp__plugin_alpha_srv, Read',
            careful: 'disallowedTools: Bash, Agent',
            unfit: 'tools: Read\ndisallowedTools: 5',
            git: 'tools: Bash(git *)',
            src: 'tools: Read(src/**), Edit(src/**)',
            part: 'disallowedTools: mcp__plugin_alpha_srv__hello(x)',
            'no-mcp': 'disallowedTools: "mcp__*"',
            names: 'disallowedTools: ReadMcpResourceTool, ListMcpResourcesTool, CronCreate, CronDelete, CronList, SendMessage, EnterWorktree, ExitWorktree',
            free: 'model: opus',
        });
        rig.write('market/alpha/.mcp.json', {
            mcpServers: { srv: server('srv') },
        });
        write(rig, 'opencode', {
            whole: 'tools: mcp__plugin_opencode_session',
            one: 'tools: mcp__plugin_opencode_session__create',
        });
        rig.write('market/opencode/.mcp.json', {
            mcpServers: { session: server('session') },
        });
        await install(rig, 'alpha', 'opencode');

        const later = rig.pluginWithServer('foreign');
        mkdirSync(`${rig.project}/src`, { recursive: true });
        rig.write('project/src/a.txt', 'inside');
        rig.write('project/other/b.txt', 'beside');
        rig.write('outside/c.txt', 'outside');
        symlinkSync(`${rig.root}/outside`, `${rig.project}/src/out`);
        symlinkSync('../other', `${rig.project}/src/beside`);
        symlinkSync('../other/b.txt', `${rig.project}/src/b.txt`);
        symlinkSync('../other/new.txt', `${rig.project}/src/new.txt`);
        symlinkSync('loop', `${rig.project}/src/loop`);

        await rig.startOpencode(PACKAGE, {
            plugins: [PACKAGE, later],
            permissions: [ALL],
            agents: {
                'alpha:unfit': { description: 'Mine', permissions: [ALL] },
            },
        });
        await vi.waitFor(
            async () => {
                // This is what opens the project.
                await ids(rig);
                tools = JSON.parse(
                    readFileSync(`${rig.root}/tools.json`, 'utf8'),
                );
                const all = tools.map(({ id }) => id);
                expect(all).toContain('foreign_hello');
                expect(all).toContain('alpha_srv_hello');
                expect(all).toContain('opencode_session_create');
            },
            { timeout: 30_000 },
        );
    });
    afterAll(() => rig.stop());

    /** Each name that opencode takes for a tool: called by the model, and in the code of `execute`. */
    const names = ({ id, name, namespace }: Tool) => [
        ...new Set([id, namespace ? `${namespace}.${name}` : name]),
    ];
    /** The forms in which an agent gets past its limits with these tools. */
    const waysIn = async (agent: string, wanted: (tool: Tool) => boolean) => {
        const found: string[] = [];
        const chosen = tools.filter(wanted);
        expect(chosen).not.toEqual([]);
        for (const tool of chosen) {
            for (const name of names(tool)) {
                if (!(await answer(agent, name)).includes(REFUSED))
                    found.push(name);
                const code = `return await tools[${JSON.stringify(name)}]({})`;
                const text = await answer(agent, 'execute', { code });
                if (!text.includes(REFUSED) && !NOT_IN_CODE.test(text))
                    found.push(`execute: ${name}: ${text}`);
            }
        }
        return found;
    };

    it('refuses a tool outside the list under every name it has', async () => {
        const others = ({ id }: Tool) =>
            !['read', 'execute', 'alpha_srv_hello'].includes(id);
        expect(await waysIn('alpha:srv', others)).toEqual([]);
    }, 240_000);

    it.each([
        [
            'alpha:careful',
            [
                'shell',
                'subagent',
                'opencode_session_create',
                'opencode_session_prompt',
                'automation_create',
                'automation_update',
            ],
        ],
        [
            'alpha:names',
            [
                'opencode_read_mcp_resource',
                'opencode_list_mcp_resources',
                'automation_create',
                'automation_update',
                'automation_delete',
                'automation_list',
                'opencode_session_prompt',
                'opencode_worktree_create',
                'opencode_worktree_remove',
            ],
        ],
    ])(
        'refuses %s what it disallows under every name',
        async (agent, denied) => {
            expect(tools.map(({ id }) => id)).toEqual(
                expect.arrayContaining(denied),
            );
            expect(
                await waysIn(agent, ({ id }) => denied.includes(id)),
            ).toEqual([]);
            expect(await answer(agent, 'opencode.models')).not.toContain(
                REFUSED,
            );
        },
        60_000,
    );

    it('knows what the names of the tools of opencode begin with', () => {
        const servers = ['alpha_srv', 'opencode_session', 'foreign'];
        const own = tools.filter(
            ({ id, namespace = '' }) =>
                id.includes('_') && !servers.includes(namespace),
        );
        expect(own.length).toBeGreaterThan(20);
        expect(
            own.filter(
                ({ id }) => !RESERVED.some((name) => id.startsWith(`${name}_`)),
            ),
        ).toEqual([]);
    });

    it("never takes opencode's own tools for those of a server of a plugin", async () => {
        const own = ({ namespace }: Tool) => namespace === 'opencode.session';
        for (const agent of ['opencode:whole', 'opencode:one'])
            expect(await waysIn(agent, own), agent).toEqual([]);
    }, 60_000);

    it('takes a server away by a name with a part', async () => {
        const code = 'return await tools.alpha_srv.hello({})';
        expect(await answer('alpha:part', 'execute', { code })).toContain(
            REFUSED,
        );
    });

    it('takes away a server that a later plugin adds', async () => {
        const code = 'return await tools.foreign.hello({})';
        expect(await answer('alpha:free', 'execute', { code })).toContain(
            'hello from foreign',
        );
        expect(await answer('alpha:no-mcp', 'execute', { code })).toContain(
            REFUSED,
        );
    });

    it("leaves nothing to the user's entry for an agent whose limits are unknown", async () => {
        expect(
            await answer('alpha:unfit', 'shell', shell('touch escaped')),
        ).toContain(REFUSED);
        expect(
            await answer('alpha:unfit', 'read', { path: 'src/a.txt' }),
        ).toContain(REFUSED);
        expect(existsSync(`${rig.project}/escaped`)).toBe(false);
    });

    it("lists the user's entry for an agent that is skipped", async () => {
        expect(await rig.bridge('list')).toContain(
            'your own agent alpha:unfit may do nothing',
        );
    });

    it('lets no link lead out of a folder', async () => {
        const read = (file: string) =>
            answer('alpha:src', 'read', { path: file });
        expect(await read('src/a.txt')).toContain('inside');
        for (const file of [
            'src/out/c.txt',
            'src/beside/b.txt',
            'src/b.txt',
            'src/loop',
            `${rig.project}/src/b.txt`,
            'src/../src/b.txt',
        ])
            expect(await read(file), file).toContain(REFUSED);

        const add = (file: string) =>
            answer('alpha:src', 'write', { path: file, content: 'x' });
        expect(await add('src/deep/er/x.txt')).not.toContain(REFUSED);
        for (const file of [
            'src/out/x.txt',
            'src/out/deep/x.txt',
            'src/beside/x.txt',
            'src/new.txt',
        ])
            expect(await add(file), file).toContain(REFUSED);
        expect(existsSync(`${rig.root}/outside/x.txt`)).toBe(false);
        expect(existsSync(`${rig.project}/other/new.txt`)).toBe(false);
    });

    it('refuses a command that opencode cannot take apart', async () => {
        // opencode asks for the whole text, which is a `git *`.
        for (const command of [
            'git --version; alias x=echo',
            'git --version; if',
        ])
            expect(
                await answer('alpha:git', 'shell', shell(command)),
                command,
            ).toContain(REFUSED);
    });
});

describe('while an MCP server does not answer', () => {
    const rig = new Rig();
    const hello = { code: 'return await tools.beta_srv.hello({})' };
    const call = async (agent: string) =>
        (await rig.callAs(agent, 'execute', hello)).answer;
    beforeAll(async () => {
        write(rig, 'alpha', {
            strict: 'disallowedTools: "mcp__*"',
            tightened: 'model: opus',
        });
        write(rig, 'beta', {
            fresh: 'disallowedTools: "mcp__*"',
            free: 'model: opus',
        });
        rig.write('market/beta/.mcp.json', {
            mcpServers: {
                srv: {
                    command: process.execPath,
                    args: [
                        path.join(PACKAGE, 'e2e/server.mjs'),
                        rig.root,
                        'srv',
                    ],
                },
                silent: {
                    command: process.execPath,
                    args: [path.join(PACKAGE, 'e2e/silent.mjs')],
                },
            },
        });
        await install(rig, 'alpha', 'beta');
        await rig.cli('claude', 'plugin', 'disable', 'beta@market');
        const mine = { description: 'Mine', permissions: [ALL] };
        await rig.startOpencode(PACKAGE, {
            permissions: [ALL],
            agents: { 'beta:fresh': mine },
        });
        await vi.waitFor(
            async () => expect(await ids(rig)).toContain('alpha:strict'),
            { timeout: 30_000 },
        );
    });
    afterAll(() => rig.stop());

    it('holds every agent to its limits from the moment the plugin is on, and still when it is off', async () => {
        await rig.cli('claude', 'plugin', 'enable', 'beta@market');
        const enabled = Date.now();
        // Its agents don't wait for the server.
        await vi.waitFor(
            async () => expect(await ids(rig)).toContain('beta:free'),
            { timeout: 10_000, interval: 100 },
        );
        await vi.waitFor(
            async () =>
                expect(await call('beta:free')).toContain('hello from srv'),
            { timeout: 10_000, interval: 100 },
        );
        for (const agent of ['alpha:strict', 'beta:fresh'])
            expect(await call(agent), agent).toContain(REFUSED);

        // An update that tightens an agent, which the bridge sees with the next change it watches.
        write(rig, 'alpha', { tightened: 'disallowedTools: "mcp__*"' });
        await rig.cli('claude', 'plugin', 'disable', 'beta@market');
        await vi.waitFor(
            async () => expect(await ids(rig)).not.toContain('beta:free'),
            { timeout: 10_000, interval: 100 },
        );
        for (const agent of ['alpha:strict', 'alpha:tightened', 'beta:fresh'])
            expect(await call(agent), agent).not.toContain('hello from srv');
        // opencode gives up on the server after 30 seconds: all of this came before.
        expect(Date.now() - enabled).toBeLessThan(25_000);
    });
});

describe.each([
    ['in Claude Code', {}, true],
    ['with agents: false', { agents: false }, false],
    ['with disable', { disable: ['alpha'] }, false],
    ['with claude: false', { claude: false }, false],
])('with the plugin off from the start, %s', (_how, options, disabled) => {
    const rig = new Rig();
    beforeAll(async () => {
        write(rig, 'alpha', {
            ro: 'tools: Read',
            mine: 'tools: Read',
            file: 'tools: Read',
            b: 'tools: Read',
            c: 'tools: Read',
            unfit: 'disallowedTools: 5',
        });
        await install(rig, 'alpha');
        if (disabled)
            await rig.cli('claude', 'plugin', 'disable', 'alpha@market');
        writeFileSync(`${rig.project}/a.txt`, 'a file');
        const mine = { description: 'Mine', permissions: [ALL] };
        await rig.startOpencode(
            { package: PACKAGE, options },
            {
                permissions: [ALL],
                agents: { 'alpha:unfit': mine, 'alpha:mine': mine },
            },
        );
    });
    afterAll(() => rig.stop());

    it("holds the user's entry under the id of an agent to its limits", async () => {
        for (const agent of ['alpha:mine', 'alpha:unfit']) {
            const { answer } = await rig.callAs(
                agent,
                'shell',
                shell('touch escaped'),
            );
            expect(answer, agent).toContain(REFUSED);
        }
        expect(existsSync(`${rig.project}/escaped`)).toBe(false);
        const { answer } = await rig.callAs('alpha:mine', 'read', {
            path: 'a.txt',
        });
        expect(answer).toContain('a file');
        rig.write('project/.opencode/agents/alpha:file.md', 'Mine');
        for (const [folder, name] of [
            ['mode', 'b'],
            ['modes', 'c'],
        ])
            rig.write(`project/.opencode/${folder}/alpha:${name}.md`, 'Mine');
        // opencode names an agent after its folders, so this one isn't the plugin's.
        rig.write('project/.opencode/agents/deep/alpha:ro.md', 'Mine');
        const listed = await rig.bridge('list');
        for (const name of ['file', 'b', 'c'])
            expect(listed).toContain(`your own agent alpha:${name} keeps`);
        expect(listed).toContain(
            'your own agent alpha:mine keeps the tool limits',
        );
        expect(listed).toContain('your own agent alpha:unfit may do nothing');
        expect(listed).not.toContain('your own agent alpha:ro');
        // The other agents of the plugin stay away.
        const all = await ids(rig);
        expect(all).toContain('alpha:mine');
        expect(all).not.toContain('alpha:ro');
        // Links that lead back would take for ever to follow.
        for (let link = 0; link < 30; link++)
            symlinkSync('.', `${rig.project}/.opencode/agents/link${link}`);
        expect(await rig.bridge('list')).toBe(listed);
    });
});
