import { lstatSync } from 'node:fs';
import path from 'node:path';

/** PowerShell 7 comes first, then the 5.1 that every Windows has. */
const PROGRAMS = [
    ['pwsh.exe', String.raw`C:\Program Files\PowerShell\7\pwsh.exe`],
    [
        'powershell.exe',
        String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`,
    ],
] as const;

/**
 * The PowerShell that Codex CLI takes. On Windows it is given with its folder: for a bare name, Windows looks into
 * the folder that the hook runs in first. That is the project, and a repository could bring such a program.
 */
export function powershellFor(
    env: Record<string, string | undefined>,
    platform: NodeJS.Platform = process.platform,
): string {
    if (platform !== 'win32') return 'pwsh';
    // Windows tells no case apart, but a copy of its variables does.
    const folders = Object.entries(env)
        .filter(([name]) => name.toUpperCase() === 'PATH')
        .flatMap(([, value]) => (value ?? '').split(path.delimiter))
        .filter((folder) => path.isAbsolute(folder));
    for (const [name, usual] of PROGRAMS) {
        const found = [
            ...folders.map((folder) => path.join(folder, name)),
            usual,
        ].find(isThere);
        if (found) return found;
    }
    return PROGRAMS[1][1];
}

/** Also for a program of Microsoft's Store, which is a kind of link that nothing but its start can follow. */
function isThere(file: string): boolean {
    try {
        return !lstatSync(file).isDirectory();
    } catch {
        return false;
    }
}

/** A script that PowerShell takes only as it is, since it has named blocks at its top. */
function hasNamedBlocks(command: string): boolean {
    let script = command.trimStart();
    for (;;) {
        const end = script.startsWith('#')
            ? '\n'
            : script.startsWith('<#')
              ? '#>'
              : undefined;
        const at = end === undefined ? -1 : script.indexOf(end);
        if (end === undefined || at < 0) break;
        script = script.slice(at + end.length).trimStart();
    }
    if (!script.includes('{')) return false;
    const [first = '', ...rest] = script.split(/[\s{();<>]/);
    const isBlock = (word: string) =>
        /^(?:begin|process|end|clean|dynamicparam)$/i.test(word);
    const isDeclaration =
        /^(?:param|using)$/i.test(first) || script.startsWith('[');
    return isBlock(first) || (isDeclaration && rest.some(isBlock));
}

/**
 * What Codex CLI has PowerShell run for a hook's command. PowerShell itself ends with 1 whenever a program that it
 * ran last has failed. So a guard that refuses a call with code 2 would count as a broken one, and the call go on.
 */
export const withExitCode = (command: string): string =>
    hasNamedBlocks(command)
        ? command
        : `${command}\nif ($?) { exit 0 }\nif ($LASTEXITCODE) { exit $LASTEXITCODE }\nexit 1`;
