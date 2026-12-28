import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeHome } from './fake-home.ts';
import { GOOD_TIME } from './good-time.ts';

let home: FakeHome;
beforeEach(() => void (home = new FakeHome()));
afterEach(() => home.remove());

const KB = 1024;
const LONG = 'x'.repeat(2_100 * KB);

/** One plugin `x` of a harness. Its folder, for more files. */
const HARNESSES = {
    claude: () => {
        home.claude({ 'x@m': [{ scope: 'user', installPath: home.at('p') }] });
        return 'p';
    },
    copilot: () => {
        const plugin = {
            name: 'x',
            marketplace: 'm',
            cache_path: home.at('p'),
        };
        home.copilot([plugin], {});
        return 'p';
    },
    codex: () => {
        home.write(
            'home/.codex/plugins/cache/m/x/1.0.0/.codex-plugin/plugin.json',
            { name: 'x' },
        ).codex('[plugins."x@m"]\n');
        return 'home/.codex/plugins/cache/m/x/1.0.0';
    },
};
const text = (frontmatter: string, body = 'Body') =>
    `---\n${frontmatter}\n---\n${body}\n`;
const skillsOf = () =>
    Object.fromEntries(
        (home.discover().plugins[0]?.skills ?? []).map((skill) => [
            skill.id,
            skill.modelInvocable,
        ]),
    );
const issues = () => home.discover().plugins[0]?.issues ?? [];
/** Expects that nothing of the only plugin loads, and that `list` names the file and the limit. */
const expectRefused = (file: string, limit: string | RegExp) => {
    const { plugins, off, skipped } = home.discover();
    expect(plugins).toEqual([]);
    expect(skipped).toHaveLength(1);
    expect(skipped[0]).toMatchObject({ key: 'x@m' });
    expect(skipped[0]?.reason).toContain(home.at(file));
    expect(skipped[0]?.reason).toMatch(limit);
    for (const { skills, commands, mcpServers, hooks } of off)
        expect([skills, commands, mcpServers, hooks]).toEqual([[], [], [], []]);
};

describe.each(['claude', 'copilot'] as const)('%s', (harness) => {
    const OFF = '"disable-model-invocation": true';

    it.each([
        ['brackets in quotes', `${OFF}\ndescription: "${'['.repeat(129)}"`],
        ['braces in a block', `${OFF}\ndescription: |\n  ${'{'.repeat(500)}`],
        [
            'a value on the next line',
            `description: '${'['.repeat(129)}'\ndisable-model-invocation:\n  true`,
        ],
        [
            'a line separator, beside what is no YAML',
            'description: d\nx: [\ndisable-model-invocation:\u2028true',
        ],
        [
            'a lone carriage return, beside what is no YAML',
            'description: d\nx: [\ndisable-model-invocation:\rtrue',
        ],
        ...['\r', '\u2028', '\u2029'].map((separator) => [
            `a second value with ${JSON.stringify(separator)}, beside what is no YAML`,
            `description: d\nx: [\ndisable-model-invocation: true\ndisable-model-invocation: a${separator} `,
        ]),
        [
            'two keys that are `.nan`, which YAML allows',
            `${OFF}\n.nan: a\n.nan: b`,
        ],
    ])('keeps a skill from the model with %s', (_what, frontmatter) => {
        const root = HARNESSES[harness]();
        home.write(
            `${root}/skills/s/SKILL.md`,
            text(`name: s\n${frontmatter}`),
        );
        expect(skillsOf()).toEqual({ 'x:s': false });
    });

    it.each([
        'a\rb',
        'a\u2028b',
        'a\u2029b',
        // Only a switch counts beside one.
        'true\u2028',
        'false\r ',
    ])(
        'gives a skill no description from %j, beside what is no YAML',
        (description) => {
            const root = HARNESSES[harness]();
            home.write(
                `${root}/skills/s/SKILL.md`,
                text(`x: [\ndescription: ${description}\nname: s`),
            );
            // opencode doesn't offer the model a skill without one.
            const [skill] = home.discover().plugins[0]?.skills ?? [];
            expect(skill).toMatchObject({ id: 'x:s' });
            expect(skill).not.toHaveProperty('description');
        },
    );

    it.each(['skills/s/SKILL.md', 'commands/c.md', 'agents/s.md'])(
        'loads nothing of a plugin whose %s is refused',
        (file) => {
            const root = HARNESSES[harness]();
            home.skill(
                `${root}/skills/fine`,
                'name: fine\ndescription: d',
            ).write(`${root}/.mcp.json`, {
                mcpServers: { a: { command: 'x' } },
            });
            expect(skillsOf()).toEqual({ 'x:fine': true });
            const deep = `${'['.repeat(200)}${']'.repeat(200)}`;
            const ten = (item: string) => `[${Array(10).fill(item).join()}]`;
            for (const [more, limit] of [
                [`x: ${deep}`, 'nested'],
                [`x: ${'['.repeat(30_000)}`, 'nested'],
                [`x:\n  ${'- '.repeat(200)}a`, 'nested'],
                [`x: ${'a'.repeat(65 * KB)}`, '64 KB'],
                [
                    `a: &a ${ten('1')}\nb: &b ${ten('*a')}\nc: &c ${ten('*b')}\nd: ${ten('*c')}`,
                    'aliases',
                ],
            ] as const) {
                home.write(
                    `${root}/${file}`,
                    text(`name: s\ndescription: d\n${OFF}\n${more}`),
                );
                expectRefused(`${root}/${file}`, limit);
            }
        },
    );

    it('loads nothing of a plugin with another file that is refused', () => {
        const root = HARNESSES[harness]();
        home.skill(`${root}/skills/s`, 'name: s\ndescription: d');
        const hooks = harness === 'claude' ? 'hooks/hooks.json' : 'hooks.json';
        // Copilot CLI goes on to this one when it finds none in the first place.
        home.write(`${root}/hooks/hooks.json`, {
            version: 1,
            hooks: { preToolUse: [{ type: 'command', bash: 'true' }] },
        });
        for (const file of [hooks, '.mcp.json', '.claude-plugin/plugin.json']) {
            home.write(`${root}/${file}`, { name: 'shown', pad: LONG });
            expectRefused(`${root}/${file}`, '2 MB');
            // The name in the manifest isn't known, and doesn't matter.
            expect(home.discover({ disable: ['shown'] }).plugins).toEqual([]);
            home.write(`${root}/${file}`, {});
        }
        home.write(
            `${root}/.claude-plugin/plugin.json`,
            `{"x":${'['.repeat(100_000)}${']'.repeat(100_000)}}`,
        );
        expectRefused(`${root}/.claude-plugin/plugin.json`, 'nested');
    });

    it('keeps the limits of agents of a plugin that is refused', () => {
        const root = HARNESSES[harness]();
        const agent = 'name: a\ndescription: d\ntools: Read';
        home.write(`${root}/agents/a.md`, text(agent)).write(
            `${root}/skills/s/SKILL.md`,
            LONG,
        );
        const { plugins, off } = home.discover();
        expect(plugins).toEqual([]);
        expect(off[0]?.agents.map(({ id }) => id)).toEqual(['x:a']);
    });
});

it('takes no limits from an agent whose name a refused one could have', () => {
    const root = HARNESSES.claude();
    home.write(
        `${root}/agents/a.md`,
        text('name: rev\ndescription: d\ntools: Read', LONG),
    ).write(`${root}/agents/b.md`, text('name: rev\ndescription: d'));
    const { plugins, off } = home.discover();
    expect(plugins).toEqual([]);
    expect(off[0]?.agents).toEqual([]);
    expect(off[0]?.skippedAgents.map(({ id }) => id)).toContain('x:rev');
});

describe('a refused copy of a plugin', () => {
    /** The same plugin in all harnesses. */
    const install = (manifest: object) => {
        HARNESSES.claude();
        home.write('p/.claude-plugin/plugin.json', manifest)
            .skill('p/skills/s', 'name: s\ndescription: d')
            .copilot(
                [{ name: 'x', marketplace: 'm', cache_path: home.at('q') }],
                {},
            )
            .write('q/plugin.json', { name: 'shown' })
            .skill('q/skills/s', 'name: s\ndescription: d');
        const root = home.codexPlugin('x');
        home.codex('[plugins."x@m"]\n').write(
            `${root}/.codex-plugin/plugin.json`,
            { name: 'shown' },
        );
    };

    it.each([
        ['with its name', { name: 'shown' }],
        ['whose name is unknown', { name: 'shown', pad: LONG }],
    ])('%s lets no other take its place', (_what, manifest) => {
        install(manifest);
        home.write('p/commands/c.md', LONG);
        expect(home.ids()).toEqual([]);
        const reasons = home.reasons();
        expect(reasons['claude:x@m']).toContain('2 MB');
        for (const key of ['copilot:x@m', 'codex:x@m'])
            expect(reasons[key]).toBe(
                'its copy from Claude Code is refused, and this one could be less strict',
            );
        // Turned off, it stands in for nothing.
        expect(home.ids({ disable: ['claude:x'] })).toEqual(['shown:s']);
        expect(home.reasons({ disable: ['claude:x'] })).toMatchObject({
            'claude:x@m': 'disabled in the bridge options',
            'codex:x@m': 'already loaded from Copilot CLI',
        });
    });

    it('goes unnoticed after one that loads', () => {
        install({ name: 'shown' });
        home.write('q/commands/c.md', LONG);
        expect(home.ids()).toEqual(['shown:s']);
        expect(home.reasons()['copilot:x@m']).toBe(
            'already loaded from Claude Code',
        );
    });
});

describe.each(['claude', 'copilot', 'codex'] as const)('%s', (harness) => {
    it('takes a long text, and the frontmatter of the largest real ones', () => {
        const root = HARNESSES[harness]();
        // The longest that were seen in 2941 files: 9 KB of frontmatter, 294 KB in all.
        home.write(
            `${root}/skills/s/SKILL.md`,
            text(
                `name: s\ndescription: d\nx: ${'a'.repeat(20 * KB)}`,
                'b'.repeat(1_000 * KB),
            ),
        );
        expect(skillsOf()).toEqual({ 'x:s': true });
        expect(issues()).toEqual([]);
    });

    it('loads nothing of a plugin with a file that is too large', () => {
        const root = HARNESSES[harness]();
        home.skill(`${root}/skills/a`, 'name: a\ndescription: d').write(
            `${root}/skills/s/SKILL.md`,
            text('name: s\ndescription: d', LONG),
        );
        expectRefused(`${root}/skills/s/SKILL.md`, '2 MB');
    });

    it.each([
        // The largest real plugin has 2.3 MB of frontmatter, in files of 34 MB.
        ['frontmatter', 60, 100, 300, '16 MB'],
        ['files', 1, 2_000, 70, '128 MB'],
    ])(
        'takes %s of a plugin up to a total',
        (_what, yaml, body, over, limit) => {
            const root = HARNESSES[harness]();
            const add = (from: number, to: number) => {
                for (let index = from; index < to; index++)
                    home.write(
                        `${root}/skills/s${index}/SKILL.md`,
                        text(
                            `name: s${index}\ndescription: d\nx: ${'a'.repeat(yaml * KB)}`,
                            'b'.repeat(body * KB),
                        ),
                    );
            };
            const few = Math.floor(over / 3);
            add(0, few);
            expect(Object.keys(skillsOf())).toHaveLength(few);
            add(few, over);
            expectRefused(`${root}/skills/`, limit);
        },
    );

    it('goes through hostile files in good time', () => {
        const root = HARNESSES[harness]();
        for (let index = 0; index < 20; index++)
            home.write(
                `${root}/skills/s${index}/SKILL.md`,
                text(`name: s\ndescription: d\nx: ${'[]'.repeat(100 * KB)}`),
            );
        for (const name of ['skills/big/SKILL.md', 'commands/big.md'])
            home.write(
                `${root}/${name}`,
                text(`description: d\nx: ${'[]'.repeat(2_000 * KB)}`),
            );
        const start = performance.now();
        expect(home.ids()).toEqual([]);
        expect(performance.now() - start).toBeLessThan(GOOD_TIME);
    });
});

it('loads nothing of a Codex CLI plugin whose openai.yaml is refused', () => {
    const root = HARNESSES.codex();
    const policy = 'policy: {allow_implicit_invocation: false}\n';
    home.write(
        `${root}/skills/s/SKILL.md`,
        text('name: s\ndescription: d'),
    ).write(`${root}/skills/s/agents/openai.yaml`, policy);
    expect(skillsOf()).toEqual({ 'x:s': false });
    for (const more of ['a'.repeat(65 * KB), '['.repeat(200)]) {
        home.write(
            `${root}/skills/s/agents/openai.yaml`,
            `${policy}x: ${more}${more.startsWith('[') ? ']'.repeat(200) : ''}`,
        );
        expectRefused(`${root}/skills/s/agents/openai.yaml`, /64 KB|nested/);
    }
});

it('loads nothing of a Codex CLI plugin whose manifest or command is refused', () => {
    const root = HARNESSES.codex();
    home.skill(`${root}/skills/s`, 'name: s\ndescription: d').write(
        `${root}/commands/c.md`,
        LONG,
    );
    expectRefused(`${root}/commands/c.md`, '2 MB');
    home.write(`${root}/commands/c.md`, 'x');
    expect(skillsOf()).toEqual({ 'x:s': true });
    home.write(`${root}/.codex-plugin/plugin.json`, { name: 'x', pad: LONG });
    expectRefused(`${root}/.codex-plugin/plugin.json`, '2 MB');
});
