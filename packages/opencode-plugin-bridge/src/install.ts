import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import {
    bridgeEntries,
    configFiles,
    configFolders,
    foldersTo,
    globalFolder,
    listedIn,
    NAME,
} from './config.ts';
import { contains, destination, isDirectory, readObject } from './files.ts';

import { printable } from './printable.ts';

const run = promisify(execFile);

/** Where the bridge is added: to the user's own opencode config, or to that of one project. */
export interface Target {
    scope: 'global' | 'project';
    /** The folder that gets the config file. */
    folder: string;
    /** The config file that already lists the bridge there. It is left as it is, with its version and options. */
    listed?: string;
    /** The user's own config gives the bridge options, which opencode replaces by those of the project's entry. */
    hidesOptions: boolean;
}

export function globalTarget(): Target {
    // opencode adds to this one when it is set.
    const folder = process.env.OPENCODE_CONFIG_DIR || globalFolder();
    return {
        scope: 'global',
        folder,
        listed: listedIn([folder]),
        hidesOptions: false,
    };
}

export function projectTarget(directory: string): Target {
    const start = path.resolve(directory);
    if (!isDirectory(start))
        throw new Error(`${printable(start)} is not a folder`);
    const folders = foldersTo(start);
    const root = folders[0] ?? start;
    const folder = path.join(root, '.opencode');
    // A repository can bring a link that leads to any folder of the user, such as a harness's store.
    for (const file of configFiles(folder)) {
        const leadsTo = destination(file);
        if (leadsTo === undefined || !contains(root, leadsTo))
            throw new Error(`${printable(file)} leads out of the project`);
    }
    return {
        scope: 'project',
        folder,
        listed: listedIn(configFolders(folders)),
        hidesOptions: configFiles(globalFolder())
            .flatMap((file) => bridgeEntries(readObject(file)))
            .some(({ options }) => options !== undefined),
    };
}

/** Has opencode download the bridge and add it to the config. Returns what opencode says. */
export async function install({ scope, folder }: Target): Promise<string> {
    const version = await opencode(['--version']);
    // `plugin add` means something else in opencode 1.
    if (!(Number(/(\d+)\.\d+\.\d+/.exec(version)?.[1]) >= 2))
        throw new Error(`the bridge needs opencode 2 or later, not ${version}`);
    return opencode(
        ['plugin', 'add', NAME],
        // It has no flag for a project.
        scope === 'project' ? { OPENCODE_CONFIG_DIR: folder } : {},
    );
}

async function opencode(
    args: string[],
    env: NodeJS.ProcessEnv = {},
): Promise<string> {
    try {
        const { stdout } = await run('opencode', args, {
            env: { ...process.env, ...env },
            // npm's launcher is a .cmd there, which only a shell can start. Every argument is a fixed word.
            shell: process.platform === 'win32',
        });
        return stdout.trim();
    } catch (error) {
        const { code, stderr } = error as { code?: unknown; stderr?: string };
        if (code === 'ENOENT')
            throw new Error(
                'opencode is not on your PATH. Install it first: https://opencode.ai',
                { cause: error },
            );
        // Without the stack trace that follows.
        const reason = stderr?.trim().split(/\r?\n\s+at /)[0];
        throw new Error(
            `"opencode ${args.join(' ')}" failed${reason ? `: ${reason}` : ''}`,
            { cause: error },
        );
    }
}
