import { homedir, userInfo } from 'node:os';
import path from 'node:path';
import { withLimits } from './agents.ts';
import { discoverClaude } from './claude.ts';
import { discoverCodex } from './codex.ts';
import { discoverCopilot } from './copilot.ts';
import { withoutTaken } from './mcp.ts';
import { DEFAULTS, type Options } from './options.ts';
import type { BridgedPlugin, Discovery, Harness, Machine } from './types.ts';

const NAMES: Record<Harness, string> = {
    claude: 'Claude Code',
    copilot: 'Copilot CLI',
    codex: 'Codex CLI',
};

export function thisMachine(): Machine {
    const home = homedir();
    return {
        // An empty or relative HOME would make a folder of the project the user's own.
        home: path.isAbsolute(home) ? home : userInfo().homedir,
        env: process.env,
        platform: process.platform,
    };
}

/** Finds every plugin to bridge into the project, and says why any other one is left out. */
export function discover(
    projectDirs: string[],
    options: Options = DEFAULTS,
    machine: Machine = thisMachine(),
): Discovery {
    const all = [
        {
            on: options.claude,
            ...discoverClaude(machine, projectDirs, options),
        },
        { on: options.copilot, ...discoverCopilot(machine, projectDirs) },
        // Its plugins have no agents, whose limits would hold with the harness off. So it isn't read then.
        ...(options.codex
            ? [{ on: true, ...discoverCodex(machine, projectDirs) }]
            : []),
    ];
    const found = all.filter(({ on }) => on);
    const result: Discovery = {
        plugins: [],
        // Those that a harness turned off come last: what the options turn off could be on.
        off: [],
        skipped: found.flatMap((item) => item.skipped),
        watched: [...new Set(all.flatMap((item) => item.watched))],
    };
    // The first harness that has a plugin of a name keeps it: Claude Code, Copilot CLI, Codex CLI.
    const owner = new Map<string, Harness>();
    for (const plugin of found.flatMap((item) => item.plugins)) {
        const { harness, key, name } = plugin;
        const skip = (reason: string) =>
            result.skipped.push({ harness, key, reason });
        if (isDisabled(plugin, options.disable)) {
            skip('disabled in the bridge options');
            result.off.push(plugin);
            continue;
        }
        const first = owner.get(name) ?? harness;
        if (first !== harness) {
            skip(`already loaded from ${NAMES[first]}`);
            result.off.push(plugin);
            continue;
        }
        owner.set(name, harness);
        if (!options.agents) result.off.push(plugin);
        result.plugins.push({
            ...plugin,
            // One that was made of a command is both: either switch turns it off.
            skills: options.skills
                ? plugin.skills.filter(
                      ({ fromCommand }) => options.commands || !fromCommand,
                  )
                : [],
            skippedSkills: options.skills ? plugin.skippedSkills : [],
            commands: options.commands ? plugin.commands : [],
            skippedCommands: options.commands ? plugin.skippedCommands : [],
            agents: options.agents ? plugin.agents : [],
            skippedAgents: options.agents ? plugin.skippedAgents : [],
            mcpServers: options.mcp ? plugin.mcpServers : [],
            skippedServers: options.mcp ? plugin.skippedServers : [],
            hooks: options.hooks ? plugin.hooks : [],
            skippedHooks: options.hooks ? plugin.skippedHooks : [],
        });
    }
    result.off.push(
        ...all.flatMap(({ on, plugins }) => (on ? [] : plugins)),
        ...all.flatMap(({ off }) => off),
    );
    result.off = result.off.map((plugin) => ({
        ...plugin,
        skills: [],
        skippedSkills: [],
        commands: [],
        skippedCommands: [],
        mcpServers: [],
        skippedServers: [],
        hooks: [],
        skippedHooks: [],
        secrets: {},
    }));
    result.plugins = withLimits(withoutTaken(result.plugins));
    return result;
}

function isDisabled(
    { harness, key, name }: BridgedPlugin,
    disable: string[],
): boolean {
    return [name, key, key.split('@')[0] ?? key].some(
        (id) => disable.includes(id) || disable.includes(`${harness}:${id}`),
    );
}
