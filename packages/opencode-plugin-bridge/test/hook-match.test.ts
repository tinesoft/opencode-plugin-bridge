import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { matchesRule, matchesSubject } from '../src/hooks/match.ts';

// Every case was seen in Claude Code 2.1.358 or Copilot CLI 1.0.129.

// With a drive on Windows, which is a folder in rules.
const places = {
    directory: path.resolve('/work/project'),
    home: path.resolve('/home/me'),
};
const root = path
    .resolve('/')
    .replaceAll('\\', '/')
    .replace(/^(\w):/, (_, letter: string) => `/${letter.toLowerCase()}`);

describe('matchers', () => {
    const covered = (
        format: 'claude' | 'camel' | 'pascal',
        matchers: (string | undefined)[],
        subject = format === 'camel'
            ? { name: 'bash' }
            : { name: 'Bash', ...(format === 'pascal' && { alias: 'bash' }) },
    ) => matchers.filter((item) => matchesSubject(format, item, subject));

    it('follow Claude Code', () => {
        const yes = [undefined, '', '*', 'Bash', 'Edit|Bash', 'Edit, Bash'];
        expect(covered('claude', [...yes, 'as.', '^Bash$'])).toHaveLength(8);
        expect(covered('claude', ['bash', 'Ba', 'Shell', '[', '**'])).toEqual(
            [],
        );
        expect(
            covered('claude', ['Task', 'Agent', 'Skill'], {
                name: 'Agent',
                alias: 'Task',
            } as never),
        ).toEqual(['Task', 'Agent']);
        expect(
            covered('claude', ['mcp__p_s', 'mcp__p_s__.*', 'mcp__p_s__t'], {
                name: 'mcp__p_s__t',
            }),
        ).toEqual(['mcp__p_s__.*', 'mcp__p_s__t']);
    });

    it('follow Copilot CLI, for both spellings of an event', () => {
        const camel = ['bash', 'ba.*', 'bash|edit', '^bash$', '.*'];
        expect(covered('camel', camel)).toEqual(camel);
        expect(covered('camel', ['Bash', 'ba', 'Edit|Bash', '('])).toEqual([]);
        const pascal = [
            ...['*', '', '**', 'bash', 'Bash', 'bash|edit', 'Edit|Bash'],
            ...['^Bash$', 'Ba.*', 'B.*h', '(Bash|Edit)', 'Bash|'],
        ];
        expect(covered('pascal', pascal)).toEqual(pascal);
        expect(
            covered('pascal', [
                ...['ba', 'ba.*', 'Edit, Bash', 'Shell', '^Ba', 'as.'],
                ...['Bash |Edit', 'BASH', '(', 'Edit|'],
            ]),
        ).toEqual([]);
    });
});

describe('the "if" field', () => {
    const covers = (rule: string, name: string, input: object) =>
        matchesRule(rule, { name, input: { ...input } }, places);

    it.each([
        ['Bash', 'echo x'],
        ['Bash(*)', 'echo x'],
        ['Bash()', 'echo x'],
        ['Bash(git *)', 'git'],
        ['Bash(git *)', 'FOO=bar git push --dry-run'],
        ['Bash(git *)', 'echo a && git status'],
        ['Bash(git *)', 'echo x | git hash-object --stdin'],
        ['Bash(git *)', 'echo $(git status)'],
        ['Bash(git *)', 'if true; then git status; fi'],
        ['Bash(git *)', 'for f in a; do git status; done'],
        ['Bash(git *)', '(git status)'],
        ['Bash(git *)', '{ git status; }'],
        ['Bash(git *)', '! git status'],
        ['Bash(git *)', 'cat <<E\ngit status\nE'],
        ['Bash(git *)', 'env A=1 git status'],
        ['Bash(git *)', 'sudo git status'],
        ['Bash(git *)', 'timeout 5 git status'],
        ['Bash(git *)', 'nice git status'],
        ['Bash(git *)', 'nohup git status'],
        ['Bash(git *)', 'xargs git status'],
        ['Bash(git *)', 'command git status'],
        ['Bash(git *)', 'time git status'],
        ['Bash(git *)', 'git\tstatus'],
        ['Bash(git *)', '"git" status'],
        ['Bash(git *)', '\\git status'],
        ['Bash(git*)', 'gitk x'],
        ['Bash(git:*)', 'git status'],
        ['Bash(git status:*)', 'git status -s'],
        ['Bash(git  status)', 'git status'],
        ['Bash(git status)', 'git status > x'],
        ['Bash(git status)', 'git status 2>&1'],
        ['Bash(* status)', 'git status'],
        ['Bash(*git*)', 'echo git'],
        ['Bash(date)', 'echo $(date)'],
        // What these do is only known once they run.
        ['Bash(git push *)', 'echo $(date)'],
        ['Bash(git push *)', 'echo "$(date)"'],
        ['Bash(git push *)', 'echo `date`'],
        ['Bash(git push *)', 'cat <(date)'],
        ['Bash(git push *)', '$X y'],
        ['Bash(git push *)', 'echo $X'],
        ['Bash(git push)', 'echo $X'],
        // Claude Code takes none of these apart, and then runs every hook.
        ['Bash(git *)', 'function f { rm x; }; f'],
        ['Bash(git *)', '$X rm y'],
        ['Bash(git *)', "$'rm' x"],
        ['Bash(git *)', 'echo ${X:-$(rm x)}'],
        ['Bash(git *)', 'echo $((1+$(rm x)))'],
        ['Bash(git *)', '[[ -n $(rm x) ]]'],
        ['Bash(git *)', 'case x in x) rm x;; esac'],
        ['Bash(git *)', 'cat <<E\nx\nE'],
        ['Bash(git *)', 'echo {a,b}'],
        ['Bash(git *)', 'cd $X && ls'],
        ['Bash(git *)', 'node $X'],
        ['Bash(git *)', "echo 'unterminated"],
        ['Bash(git *)', 'echo a\u00a0b'],
        ['Bash(git *)', `echo ${'a'.repeat(10_000)}`],
        ['Bash(git *)', 'doas git status'],
        ['Bash(git *)', 'sudo -u me git status'],
        ['Bash(git *)', 'env -S "git status"'],
        ['Bash(sudo *)', 'sudo git status'],
        ['Bash(A=1 *)', 'A=1 git status'],
        ['Bash(git "a b")', 'git "a b"'],
        ['Bash(git *)', "cat <<'E'\nx\nE\ngit status"],
    ])('%s covers %j', (rule, command) => {
        expect(covers(rule, 'Bash', { command })).toBe(true);
    });

    it.each([
        ['Bash(git *)', 'echo $(date)'],
        ['Bash(git *)', 'echo $HOME'],
        ['Bash(git push *)', 'echo $HOME'],
        ['Bash(git push *)', 'echo $((1+1))'],
        ['Bash(git push *)', "echo '$(date)'"],
        ['Bash(git *)', 'echo "git x"'],
        ['Bash(git *)', '/usr/bin/git status'],
        ['Bash(git *)', 'bash -c "git status"'],
        ['Bash(git *)', 'gitk x'],
        ['Bash(git *)', 'echo x > git'],
        ['Bash(git *)', 'echo a; # git x'],
        ['Bash(git status)', 'git status -s'],
        ['Bash(git push *)', 'X=$(date)'],
        ['Bash(git push *)', '[[ -f a && -f b ]]'],
        ['Bash(git push *)', 'if [ -f a ]; then echo b; fi'],
        [
            'Bash(git push *)',
            `git commit -m "$(cat <<'E'\nIt's (git push x)\nE\n)" && git status`,
        ],
        ['Bash(rm *)', "cat <<'E'\nrm x\nE"],
        ['Bash(git status > x)', 'git status > x'],
        ['Bash(echo a && echo b)', 'echo a && echo b'],
        ['bash(git *)', 'git status'],
        ['Read(*)', 'echo x'],
        ['*', 'echo x'],
        ['Bash(', 'echo x'],
    ])('%s does not cover %j', (rule, command) => {
        expect(covers(rule, 'Bash', { command })).toBe(false);
    });

    it.each([
        ['Read(*.ts)', 'src/b.ts', true],
        ['Read(src/**)', 'src/b.ts', true],
        ['Read(src/**)', 'deep/src/c.ts', false],
        ['Read(**/src/**)', 'deep/src/c.ts', true],
        ['Read(/src/**)', 'src/b.ts', true],
        ['Read(./src/**)', 'src/b.ts', true],
        ['Read(b.ts)', 'src/b.ts', true],
        ['Read(src/*)', 'src/b.ts', true],
        ['Read(src)', 'src/b.ts', true],
        ['Read(SRC/**)', 'src/b.ts', true],
        ['Read(src/?.ts)', 'src/b.ts', true],
        ['Read(*.{ts,js})', 'src/b.ts', false],
        ['Read(*.ts)', '../out/z.ts', true],
        [`Read(/${root}work/out/**)`, '../out/z.ts', true],
        ['Read(//**/z.ts)', '../out/z.ts', true],
        ['Edit(*.ts)', 'src/b.ts', false],
        ['Read([ab].ts)', 'src/b.ts', true],
        ['Read([!b].ts)', 'src/b.ts', false],
        ['Read(src/\\[x\\]/*)', 'src/[x]/b.ts', true],
        ['Read(*/z.ts)', '../out/z.ts', true],
        ['Read(**/z.ts)', '../out/z.ts', true],
        ['Read(src//b.ts)', 'src/b.ts', true],
        ['Read(src/**)', 'src', true],
        ['Read([b-a].ts)', 'src/b.ts', true],
    ])('%s with %s: %s', (rule, file, expected) => {
        const file_path = path.join(places.directory, file);
        expect(covers(rule, 'Read', { file_path })).toBe(expected);
    });

    it.runIf(process.platform === 'win32').each([
        ['C:/work/**', 'C:\\work\\a.ts', true],
        ['c:/WORK/**', 'C:\\work\\a.ts', true],
        ['C:\\work\\**', 'C:\\work\\a.ts', true],
        ['C:\\work\\*.ts', 'C:\\work\\a.ts', true],
        ['//C:/work/**', 'C:\\work\\a.ts', true],
        ['//c/work/**', 'C:\\work\\a.ts', true],
        ['//work/**', 'C:\\work\\a.ts', false],
        ['D:/work/**', 'C:\\work\\a.ts', false],
    ])('Read(%s) with %s on Windows: %s', (rule, file_path, expected) => {
        expect(covers(`Read(${rule})`, 'Read', { file_path })).toBe(expected);
    });

    it('takes only some rules of other tools', () => {
        expect(covers('Glob(*.ts)', 'Glob', { pattern: '*.ts' })).toBe(true);
        expect(covers('Grep(nope)', 'Grep', { pattern: 'foo' })).toBe(false);
        const url = 'http://a.invalid/x';
        expect(covers('WebFetch(domain:a.invalid)', 'WebFetch', { url })).toBe(
            false,
        );
        expect(covers('mcp__s__t', 'mcp__s__t', {})).toBe(true);
        expect(covers('mcp__s__*', 'mcp__s__t', {})).toBe(false);
    });
});
