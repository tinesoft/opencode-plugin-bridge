import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { readObject, record } from './files.ts';
import { isRecord } from './frontmatter.ts';

/** The bridge, as npm and an opencode config call it. */
export const NAME = 'opencode-plugin-bridge';

/** The folder of the user's own opencode config. */
export const globalFolder = () =>
    path.join(
        process.env.XDG_CONFIG_HOME || path.join(homedir(), '.config'),
        'opencode',
    );

/** The folders from the repository's root down to the given one. Only that one outside a repository. */
export function foldersTo(directory: string): string[] {
    const folders = [directory];
    for (let at = directory; !existsSync(path.join(at, '.git')); ) {
        const parent = path.dirname(at);
        if (parent === at) return [directory];
        folders.unshift((at = parent));
    }
    return folders;
}

/** The folders in which opencode looks for a config, for a project that has these. */
export const configFolders = (projectDirs: string[]) =>
    projectDirs.flatMap((folder) => [folder, path.join(folder, '.opencode')]);

export const configFiles = (folder: string) =>
    ['opencode.json', 'opencode.jsonc'].map((name) => path.join(folder, name));

/** The entries for the bridge in an opencode config, by name or by folder. */
export function bridgeEntries(config: unknown): Record<string, unknown>[] {
    const { plugins } = record(config);
    return (Array.isArray(plugins) ? plugins : [])
        .map(
            (item): Record<string, unknown> =>
                isRecord(item) ? item : { package: item },
        )
        .filter((entry) => {
            const target = String(entry.package).replace(/[\\/]+$/, '');
            return (
                target === NAME ||
                target.startsWith(`${NAME}@`) ||
                /[\\/]opencode-plugin-bridge$/.test(target)
            );
        });
}

/** The first config file in these folders that lists the bridge. */
export const listedIn = (folders: string[]) =>
    folders
        .flatMap(configFiles)
        .find((file) => bridgeEntries(readObject(file)).length > 0);
