#!/usr/bin/env node
import { homedir } from 'node:os';
import path from 'node:path';
import { discover } from './discover.ts';
import { readObject } from './files.ts';
import { isRecord } from './frontmatter.ts';
import { readOptions, type Options } from './options.ts';
import type { Discovery } from './types.ts';

const HELP = `Shows which Claude Code and Copilot CLI plugins opencode can use, and why others are left out.

Usage: opencode-plugin-bridge list [--json] [directory]`;

const NAME = 'opencode-plugin-bridge';

/** The options from the last opencode config that lists the bridge: global first, then the project. */
function configuredOptions(directory: string): Options {
    const { env } = process;
    const global = path.join(
        env.XDG_CONFIG_HOME || path.join(homedir(), '.config'),
        'opencode',
    );
    let options: unknown;
    for (const folder of [global, directory, path.join(directory, '.opencode')])
        for (const file of ['opencode.json', 'opencode.jsonc']) {
            const plugins = readObject(path.join(folder, file))?.plugins;
            for (const item of Array.isArray(plugins) ? plugins : []) {
                const entry: Record<string, unknown> = isRecord(item)
                    ? item
                    : { package: item };
                const target = String(entry.package).replace(/[\\/]+$/, '');
                if (
                    target === NAME ||
                    target.startsWith(`${NAME}@`) ||
                    /[\\/]opencode-plugin-bridge$/.test(target)
                )
                    options = entry.options;
            }
        }
    return readOptions(options);
}

function describe({ plugins, skipped }: Discovery): string {
    const lines: string[] = [];
    for (const plugin of plugins) {
        lines.push(
            `+ ${plugin.key} (${plugin.harness}): ${count(plugin.skills.length, 'skill')}, ${count(plugin.commands.length, 'command')}`,
            `    from ${plugin.root}`,
        );
        const ids = [...plugin.skills, ...plugin.commands].map(({ id }) => id);
        if (ids.length) lines.push(`    ${ids.join(', ')}`);
        if (plugin.notCarriedOver.length)
            lines.push(
                `    not carried over: ${plugin.notCarriedOver.join(', ')}`,
            );
        for (const issue of plugin.issues) lines.push(`    ! ${issue}`);
    }
    for (const { key, harness, reason } of skipped)
        lines.push(`- ${key} (${harness}): ${reason}`);
    return lines.join('\n') || 'No Claude Code or Copilot CLI plugins found.';
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

function main(args: string[]): number {
    const [command, ...rest] = args;
    const flags = rest.filter((arg) => arg.startsWith('-'));
    const [directory = '.', ...extra] = rest.filter(
        (arg) => !arg.startsWith('-'),
    );
    if (command === undefined || command === '--help' || command === '-h') {
        console.log(HELP);
        return 0;
    }
    if (
        command !== 'list' ||
        extra.length ||
        flags.some((flag) => flag !== '--json')
    ) {
        console.error(HELP);
        return 2;
    }
    const target = path.resolve(directory);
    const result = discover([target], configuredOptions(target));
    if (flags.length) {
        const plugins = result.plugins.map((plugin) => ({
            ...plugin,
            skills: plugin.skills.map(({ id, path }) => ({ id, path })),
            commands: plugin.commands.map(({ id, path }) => ({ id, path })),
            userConfig: undefined,
        }));
        console.log(
            JSON.stringify({ plugins, skipped: result.skipped }, null, 2),
        );
    } else console.log(describe(result));
    return 0;
}

try {
    process.exitCode = main(process.argv.slice(2));
} catch (error) {
    console.error(`${NAME}: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
}
