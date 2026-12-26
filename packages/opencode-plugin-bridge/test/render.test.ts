import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readOptions } from '../src/options.ts';
import { isDynamic, parseArguments, render, runShell } from '../src/render.ts';
import { substitute } from '../src/variables.ts';

const echo = async (command: string) => `<${command}>`;

describe('arguments', () => {
    it('splits like a shell and keeps Windows paths', () => {
        expect(parseArguments(`a "b c" 'd e' f\\ g "" C:\\dir\\x`)).toEqual([
            'a',
            'b c',
            'd e',
            'f g',
            '',
            'C:\\dir\\x',
        ]);
    });

    it('fills every placeholder form once', async () => {
        const body = '$ARGUMENTS | $ARGUMENTS[1] | $0 | $file';
        expect(await render(body, 'one $0', { names: ['file'] })).toBe(
            'one $0 | $0 | one | one',
        );
    });

    it('appends arguments a body has no place for', async () => {
        expect(await render('Do it.', 'now')).toBe('Do it.\n\nARGUMENTS: now');
    });

    it('leaves positional placeholders alone without arguments', async () => {
        expect(await render("awk '{print $1}' $ARGUMENTS", '')).toBe(
            "awk '{print $1}'",
        );
    });
});

describe('embedded commands', () => {
    it('runs both forms and replaces them with their output', async () => {
        const body = 'Diff: !`git diff`\n```!\nnode -v\npwd\n```\nend';
        expect(await render(body, '', { run: echo })).toBe(
            'Diff: <git diff>\n<node -v\npwd>\nend',
        );
    });

    it('never runs what the user typed', async () => {
        const run = async (command: string) => command;
        expect(await render('$ARGUMENTS', 'x !`rm -rf /`', { run: echo })).toBe(
            'x !`rm -rf /`',
        );
        expect(await render('!`cat $0`', `"a'; rm b"`, { run })).toBe(
            `cat 'a'\\''; rm b'`,
        );
        expect(
            await render('!`cat $0`', `"a'b"`, { run, shell: 'powershell' }),
        ).toBe("cat 'a''b'");
    });

    it('stays text without a runner', async () => {
        expect(await render('!`ls`', '')).toBe('!`ls`');
    });
});

it('tells a static body from a dynamic one', () => {
    expect(isDynamic('Costs $5 and `!x`')).toBe(true);
    expect(isDynamic('Plain text, `code!`')).toBe(false);
    expect(isDynamic('Use $file', ['file'])).toBe(true);
});

it('fills in paths and saved options, and leaves unknown references visible', () => {
    const plugin = { root: '/r', dataDir: '/d', userConfig: { url: 'u' } };
    const text =
        '${CLAUDE_PLUGIN_ROOT} ${PLUGIN_ROOT} ${COPILOT_PLUGIN_DATA} ${CLAUDE_PROJECT_DIR} ' +
        '${CLAUDE_SKILL_DIR} ${user_config.url} ${user_config.token} ${HOME}';
    expect(substitute(text, plugin, '/p', '/r/skills/a/SKILL.md')).toBe(
        '/r /r /d /p /r/skills/a u ${user_config.token} ${HOME}',
    );
});

it('rejects options it does not understand', () => {
    expect(readOptions(undefined)).toMatchObject({ claude: true, disable: [] });
    expect(readOptions({ copilot: false, disable: ['x'] })).toMatchObject({
        copilot: false,
    });
    expect(() => readOptions({ copliot: false })).toThrow('unknown option');
    expect(() => readOptions({ shell: 'no' })).toThrow('true or false');
    expect(() => readOptions({ disable: 'x' })).toThrow('list');
});

// The stand-ins are shell scripts, which Windows can't start.
it.skipIf(process.platform === 'win32')(
    'runs PowerShell as pwsh, and as powershell where only that exists',
    async () => {
        const bin = mkdtempSync(path.join(tmpdir(), 'bridge-bin-'));
        const install = (name: string) =>
            writeFileSync(
                path.join(bin, name),
                `#!/bin/sh\necho "${name}: $4"\n`,
                { mode: 0o755 },
            );
        const run = () =>
            runShell('powershell', 'Get-Date', {
                cwd: bin,
                env: { PATH: bin },
            });
        try {
            expect(await run()).toContain('command failed');
            install('powershell');
            expect(await run()).toBe('powershell: Get-Date');
            install('pwsh');
            expect(await run()).toBe('pwsh: Get-Date');
        } finally {
            rmSync(bin, { recursive: true, force: true });
        }
    },
);
