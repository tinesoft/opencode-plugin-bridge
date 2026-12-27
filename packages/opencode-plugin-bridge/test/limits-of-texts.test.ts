import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeHome } from './fake-home.ts';

let home: FakeHome;
beforeEach(() => void (home = new FakeHome()));
afterEach(() => home.remove());

const TOO_MUCH = /too large/;
const KB = 1024;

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
    ])('keeps a skill from the model with %s', (_what, frontmatter) => {
        const root = HARNESSES[harness]();
        home.write(
            `${root}/skills/s/SKILL.md`,
            text(`name: s\n${frontmatter}`),
        );
        expect(skillsOf()).toEqual({ 'x:s': false });
    });

    it.each([
        ['nested too deep', `${OFF}\nx: ${'['.repeat(200)}${']'.repeat(200)}`],
        ['nested far too deep', `${OFF}\nx: ${'['.repeat(30_000)}`],
        ['nested too deep in lists', `${OFF}\nx:\n  ${'- '.repeat(200)}a`],
        ['too large', `${OFF}\nx: ${'a'.repeat(65 * KB)}`],
        [
            'made of too many aliases',
            `${OFF}\na: &a [1,1,1,1,1,1,1,1,1,1]\nb: &b [*a,*a,*a,*a,*a,*a,*a,*a,*a,*a]\nc: &c [*b,*b,*b,*b,*b,*b,*b,*b,*b,*b]\nd: [*c,*c,*c,*c]`,
        ],
    ])('leaves out what is %s', (_what, frontmatter) => {
        const root = HARNESSES[harness]();
        const given = text(`name: s\ndescription: d\n${frontmatter}`);
        home.write(`${root}/skills/s/SKILL.md`, given)
            .write(`${root}/commands/c.md`, given)
            .write(`${root}/agents/s.md`, given);
        const [plugin] = home.discover().plugins;
        expect(plugin?.skills).toEqual([]);
        expect(plugin?.commands).toEqual([]);
        expect(plugin?.agents).toEqual([]);
        expect(plugin?.issues).toEqual([
            expect.stringMatching(/^skill .*(?:too large)/),
            expect.stringMatching(/^command .*(?:too large)/),
        ]);
        expect(plugin?.skippedAgents).toEqual([
            { id: 'x:s', reason: expect.stringMatching(TOO_MUCH) },
        ]);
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

    it('leaves out a file that is too large', () => {
        const root = HARNESSES[harness]();
        home.write(
            `${root}/skills/s/SKILL.md`,
            text('name: s\ndescription: d', 'b'.repeat(3_000 * KB)),
        );
        expect(skillsOf()).toEqual({});
        expect(issues()).toEqual([expect.stringMatching(TOO_MUCH)]);
    });

    it('takes the frontmatter of a plugin up to a limit', () => {
        const root = HARNESSES[harness]();
        for (let index = 10; index < 30; index++)
            home.write(
                `${root}/skills/s${index}/SKILL.md`,
                text(
                    `name: s${index}\ndescription: d\nx: ${'a'.repeat(50 * KB)}`,
                ),
            );
        const count = Object.keys(skillsOf()).length;
        expect(count).toBeGreaterThan(5);
        expect(count).toBeLessThan(12);
        expect(issues()).toHaveLength(20 - count);
        for (const issue of issues()) expect(issue).toMatch(TOO_MUCH);
    });

    it('takes the files of a plugin up to a limit', () => {
        const root = HARNESSES[harness]();
        for (let index = 10; index < 40; index++)
            home.write(
                `${root}/skills/s${index}/SKILL.md`,
                text(`name: s${index}\ndescription: d`, 'b'.repeat(1_900 * KB)),
            );
        const count = Object.keys(skillsOf()).length;
        expect(count).toBeGreaterThan(10);
        expect(count).toBeLessThan(20);
    });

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
        expect(skillsOf()).toEqual({});
        expect(performance.now() - start).toBeLessThan(2_000);
    });
});

it('leaves out a skill of Codex CLI whose openai.yaml is refused', () => {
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
        expect(skillsOf()).toEqual({});
        expect(issues()).toEqual([expect.stringMatching(TOO_MUCH)]);
    }
});
