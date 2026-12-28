import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { powershellFor, withExitCode } from '../src/hooks/powershell.ts';
import { FakeHome } from './fake-home.ts';

// What Codex CLI does for its hooks on Windows, by its source. The hooks themselves run in codex-moments.test.ts.

let home: FakeHome;
beforeEach(() => {
    home = new FakeHome();
});
afterEach(() => home.remove());

it('takes PowerShell 7 before the older one, whatever the order of the folders', () => {
    home.write('old/powershell.exe', '').write('new/pwsh.exe', '');
    const Path = [home.at('old'), home.at('new')].join(path.delimiter);
    expect(powershellFor({ Path }, 'win32')).toBe(home.at('new/pwsh.exe'));
});

it('takes no program of the project, nor a folder', () => {
    const before = process.cwd();
    home.write('project/pwsh.exe', '').write('project/sub/pwsh.exe', '');
    mkdirSync(home.at('b/pwsh.exe'), { recursive: true });
    process.chdir(home.project);
    try {
        const PATH = ['', '.', 'sub', home.at('b')].join(path.delimiter);
        const found = powershellFor({ PATH }, 'win32');
        expect(found).toMatch(/^C:\\/);
        expect(powershellFor({}, 'win32')).toBe(found);
    } finally {
        process.chdir(before);
    }
});

// PowerShell ends with 1 when the program that it ran last has ended with 2, the code of a refusal.
it.each([
    'node guard.js',
    '# begin {}\nnode guard.js',
    'node x.js begin { }',
    'param($a) node guard.js',
    '<# without an end { begin',
])('hands on the code of a program that %j ends with', (command) => {
    expect(withExitCode(command)).toBe(
        `${command}\nif ($?) { exit 0 }\nif ($LASTEXITCODE) { exit $LASTEXITCODE }\nexit 1`,
    );
});

it.each([
    'process { exit 2 }',
    '<# a #> # b\n END{ exit 2 }',
    'param($a) begin { } process { }',
    '[CmdletBinding()] param() end { exit 2 }',
])('leaves a script with named blocks alone: %j', (command) => {
    expect(withExitCode(command)).toBe(command);
});
