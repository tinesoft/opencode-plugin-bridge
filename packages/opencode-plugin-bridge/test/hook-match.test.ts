import { describe, expect, it } from 'vitest';
import { matchesRule, matchesSubject } from '../src/hooks/match.ts';

// Every case was seen in Claude Code 2.1.358 or Copilot CLI 1.0.129.

const places = { directory: '/work/project', home: '/home/me' };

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
        ['Bash(git push *)', "echo 'unterminated"],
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
        ['Read(//work/out/**)', '../out/z.ts', true],
        ['Read(//**/z.ts)', '../out/z.ts', true],
        ['Edit(*.ts)', 'src/b.ts', false],
    ])('%s with %s: %s', (rule, file, expected) => {
        const file_path = `/work/project/${file}`;
        expect(covers(rule, 'Read', { file_path })).toBe(expected);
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
