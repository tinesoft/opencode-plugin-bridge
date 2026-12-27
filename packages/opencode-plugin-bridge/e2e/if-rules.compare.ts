import { readFileSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { afterAll, expect, it } from 'vitest';
import { matchesRule } from '../src/hooks/match.ts';
import { HookRig } from './hooks-rig.ts';
import { PACKAGE } from './rig.ts';

// For which calls a hook with an `if` rule runs, in Claude Code and in the bridge. No call goes through: a
// hook without a rule refuses each of them, and `zap` is no program.

const RULES = [
    'zap *',
    'zap x',
    'zap',
    'zap*',
    'zap:*',
    'zap "x"',
    'zap x > f',
    'zap x | cat',
    'curl *',
    'curl',
    'curl -s *',
    'git push *',
    'git push',
    'git push:*',
    'git * x',
    'git *push*',
    '*curl*',
    '* x',
    '* *',
    'sudo *',
    'sudo zap *',
    'env *',
    'xargs *',
    'echo *',
    'A=1 *',
    '/bin/zap *',
];

/** Lines on their own, many of which once showed a difference. `␤` is a line break. */
const ODD = readFileSync(path.join(PACKAGE, 'e2e/shell-lines.txt'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => line.replaceAll('␤', '\n'));

const COMMANDS = [
    'zap x',
    'zap',
    'zap $X',
    'zap "$X"',
    'zap $(zap x)',
    'zap "$(git push)"',
    'zap `curl`',
    'A=1 zap x',
    'A=$(zap x)',
    'A=$X',
    'sudo zap x',
    'sudo -u b zap $X',
    'env A=1 zap x',
    'timeout 5 zap x',
    'echo a | zap x',
    'echo a > f',
    'zap x 2>&1',
    'zap x < f > g',
    'zap \'a b\' "c d"',
    'git push',
    'git push origin $X',
    'node -e "zap x"',
    'node $X',
    '[ -f x ]',
    '[[ -n $X ]]',
    '$X x',
    '{ zap x; }',
    '(zap x)',
    'read x',
    'cat <<< x',
    'xargs zap',
    'zap {a,b}',
    'zap $((1+1))',
    'zap *.c',
    '! zap x',
    'export A=1',
    'cd $HOME',
];
const FRAMES = [
    '%s',
    ' %s ',
    '%s;',
    '%s &',
    '%s && echo b',
    'echo b && %s',
    '%s || echo b',
    'echo b; %s',
    '%s\necho b',
    'echo b\n%s\n',
    '# b\n%s',
    '%s # b',
    '%s | cat',
    '%s > f',
    '(%s)',
    '(echo b && %s)',
    'echo $(%s)',
    'echo "$(%s)"',
    'echo "a $(%s) b"',
    'echo `%s`',
    'B=$(%s)',
    'B=1; %s',
    'B=$(date); %s',
    'if %s; then echo b; fi',
    'if echo b; then %s; fi',
    'if echo b; then echo c; else %s; fi',
    'while %s; do echo b; done',
    'while echo b; do %s; done',
    'for b in c; do %s; done',
    '! %s',
    'time %s',
    'sudo %s',
    'B=1 %s',
    '{ %s; }',
    "cat <<'E' > f\nb\nE\n%s",
    "cat <<'E'\n%s\nE",
    'cat <<E\n%s\nE',
    "bash -c '%s'",
];
const lines = [
    ...new Set([
        ...ODD,
        ...FRAMES.flatMap((frame) =>
            COMMANDS.map((command) => frame.replace('%s', () => command)),
        ),
    ]),
];

const rigs: HookRig[] = [];
afterAll(() => rigs.forEach((rig) => rig.stop()));

const SIZE = 150;
const parts = Array.from({ length: Math.ceil(lines.length / SIZE) }, (_, at) =>
    lines.slice(at * SIZE, (at + 1) * SIZE),
);

type Call = { tool: string; input: Record<string, unknown> };

/** The calls for which Claude Code runs a hook that the bridge doesn't. Nothing is called: all is refused. */
async function weaker(
    rig: HookRig,
    matcher: string,
    rules: string[],
    calls: Call[],
) {
    rigs.push(rig);
    await rig.install({
        PreToolUse: [
            {
                matcher,
                hooks: [
                    { type: 'command', command: rig.record('all', '', 2) },
                    ...rules.map((rule, at) => ({
                        type: 'command',
                        if: rule,
                        command: rig.record(String(at)),
                    })),
                ],
            },
        ],
    });
    const { inputs } = await rig.inCli(...calls.map((call) => [call]));
    // The hook that refuses all has seen each.
    const seen = inputs
        .filter(({ name }) => name === 'all')
        .map(({ input }) => input.tool_input);
    expect(
        calls.filter(
            ({ input }) => !seen.some((item) => isDeepStrictEqual(item, input)),
        ),
    ).toEqual([]);
    return inputs.flatMap(({ name, input }) => {
        const rule = rules[Number(name)];
        const tool = String(input.tool_name);
        const given = input.tool_input as Record<string, unknown>;
        return rule === undefined ||
            matchesRule(
                rule,
                { name: tool, input: given },
                { directory: rig.project, home: `${rig.root}/home` },
            )
            ? []
            : [{ rule, input: given.command ?? given.file_path }];
    });
}

it.concurrent.each(parts.map((part, at) => ({ at, part })))(
    'is never weaker for shell lines, part $at',
    async ({ part }) => {
        const calls = part.map((command) => ({
            tool: 'Bash',
            input: { command, description: 'd' },
        }));
        const rules = RULES.map((rule) => `Bash(${rule})`);
        const rig = new HookRig('claude');
        expect(await weaker(rig, 'Bash', rules, calls)).toEqual([]);
    },
);

it.concurrent('is never weaker for files', async () => {
    const rig = new HookRig('claude');
    const { project, root } = rig;
    const home = `${root}/home`;
    const patterns = [
        ...'* ** *.env .env a.env src/** src/* src src/ ./src/** /src/** **/src/** **/*.env src/**/*.env'.split(
            ' ',
        ),
        ...'src/a.?nv SRC/** *.{env,ts} [ab].env [!b].env [b-a].env ~/** ~/.ssh/** ~ ~/.ssh $HOME/**'.split(
            ' ',
        ),
        ...'//** //**/id ../** !src/** *env a* .* **/.* src//a.env */a.env src/**/ / . ./ **/'.split(
            ' ',
        ),
        ...'src/(x)/** src/[x]/** src/\\[x\\]/** src/deep/**/x'.split(' '),
        'src/a b.env',
        'src/a\\ b.env',
        ' src/** ',
        `/${project}/**`,
        `${project}/**`,
        `/${home}/.ssh/id`,
    ];
    if (process.platform === 'win32')
        for (const folder of [project, home]) {
            const at = folder.replaceAll('\\', '/');
            const drive = at.replace(
                /^(\w):/,
                (_, letter: string) => `/${letter.toLowerCase()}`,
            );
            patterns.push(
                `/${drive}/**`,
                `/${drive.toUpperCase()}/**`,
                `${drive}/**`,
                `//${at}/**`,
                `/${at}/**`,
                `${at}/**`,
                `${at.toLowerCase()}/**`,
                `${folder}\\**`,
                `${folder}\\*.env`,
            );
        }
    const files = [
        ...'a.env .env src/a.env src/deep/a.env src/deep/x src src/ lib/src/a.env Src/A.ENV src/(x)/a src/[x]/a src/x/a .hidden/a a.ts ../out/a.env'
            .split(' ')
            .map((file) => path.join(project, file)),
        // Claude Code tells hooks of files in the spelling of the system.
        ...[
            `${project}/src/a b.env`,
            `${home}/.ssh/id`,
            `${home}/a.env`,
            '/nowhere/a.env',
        ].map((file) => path.resolve(file)),
    ];
    const rules = ['Read', 'Write', 'Edit'].flatMap((tool) =>
        patterns.map((pattern) => `${tool}(${pattern})`),
    );
    const calls = files.flatMap((file_path) => [
        { tool: 'Read', input: { file_path } },
        // Claude Code refuses to write there before any hook.
        ...(file_path.endsWith('/')
            ? []
            : [{ tool: 'Write', input: { file_path, content: 'x' } }]),
    ]);
    expect(await weaker(rig, 'Read|Write', rules, calls)).toEqual([]);
});
