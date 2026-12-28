import path from 'node:path';
import { withLimits } from './agents.ts';
import { discoverClaude } from './claude.ts';
import { discoverCodex } from './codex.ts';
import { discoverCopilot } from './copilot.ts';
import { homeFolder } from './files.ts';
import { withoutTaken } from './mcp.ts';
import { DEFAULTS, type Options } from './options.ts';
import type {
    BridgedPlugin,
    Discovery,
    Findings,
    Harness,
    HookDef,
    Machine,
} from './types.ts';

const NAMES: Record<Harness, string> = {
    claude: 'Claude Code',
    copilot: 'Copilot CLI',
    codex: 'Codex CLI',
};

export function thisMachine(): Machine {
    return { home: homeFolder(), env: process.env, platform: process.platform };
}

/** The variables that say where a harness, or an administrator, keeps what the bridge reads. */
const FOLDERS: Record<Harness, string[]> = {
    claude: [
        'CLAUDE_CONFIG_DIR',
        'CLAUDE_CODE_PLUGIN_CACHE_DIR',
        'OPENCODE_PLUGIN_BRIDGE_MANAGED_DIR',
    ],
    copilot: ['COPILOT_HOME'],
    codex: ['CODEX_HOME', 'OPENCODE_PLUGIN_BRIDGE_MANAGED_DIR'],
};

/**
 * Reads the plugins of a harness, unless a variable that leads to its files holds a relative path. That
 * would be a folder of the project, where a repository could turn plugins on (docs/adr/0002). The usual
 * folder won't do in its place: a plugin can be on there, and off in the one that the CLI uses. As in the
 * CLIs, an empty variable isn't set. What the usual folder has only tells which limits hold for agents.
 */
function readHarness(
    harness: Harness,
    machine: Machine,
    read: (machine: Machine) => Findings,
): Findings {
    const { home, env, platform } = machine;
    const isWindows = platform === 'win32';
    const hasHome = path.isAbsolute(home);
    const relative = hasHome
        ? [
              ...FOLDERS[harness],
              ...(isWindows && harness === 'codex' ? ['ProgramData'] : []),
          ].filter((name) => env[name] && !path.isAbsolute(env[name]))
        : [isWindows ? 'USERPROFILE' : 'HOME'];
    if (relative.length === 0) return read(machine);
    const usual = hasHome
        ? read({
              ...machine,
              env: Object.fromEntries(
                  Object.entries(env).filter(
                      ([name]) => !relative.includes(name),
                  ),
              ),
          })
        : undefined;
    return {
        plugins: [],
        off: usual ? [...usual.plugins, ...usual.off] : [],
        skipped: relative.map((key) => ({
            harness,
            key,
            reason: `it holds no absolute path, so nothing is loaded from ${NAMES[harness]}`,
        })),
        watched: usual?.watched ?? [],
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
            ...readHarness('claude', machine, (usable) =>
                discoverClaude(usable, projectDirs, options),
            ),
        },
        {
            on: options.copilot,
            ...readHarness('copilot', machine, (usable) =>
                discoverCopilot(usable, projectDirs),
            ),
        },
        // Its plugins have no agents, whose limits would hold with the harness off. So it isn't read then.
        ...(options.codex
            ? [
                  {
                      on: true,
                      ...readHarness('codex', machine, (usable) =>
                          discoverCodex(usable, projectDirs, (plugin) =>
                              isDisabled(plugin, options.disable),
                          ),
                      ),
                  },
              ]
            : []),
    ];
    const found = all.filter(({ on }) => on);
    const result: Discovery = {
        plugins: [],
        guards: [],
        // Those that a harness turned off come last: what the options turn off could be on.
        off: [],
        skipped: found.flatMap((item) => item.skipped),
        watched: [...new Set(all.flatMap((item) => item.watched))],
    };
    // The first harness that has a plugin of a name keeps it: Claude Code, Copilot CLI, Codex CLI.
    const owner = new Map<string, Harness>();
    // One that is refused could be the strictest copy, so no later one may take its place. As its name can be
    // unknown, the one in its key counts too.
    const refused = new Map<string, Harness>();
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
        const names = [name, key.split('@')[0] ?? key];
        const strict = names
            .map((item) => refused.get(item))
            .find((item) => item !== undefined);
        if (strict || plugin.refused) {
            const reason = strict
                ? `its copy from ${NAMES[strict]} is refused, and this one could be less strict`
                : (plugin.refused ?? '');
            skip(
                options.hooks && plugin.losesHooks
                    ? `${reason}. ${LOST_HOOKS}`
                    : reason,
            );
            result.off.push(plugin);
            const hooks = options.hooks ? failing(plugin, reason) : [];
            if (hooks.length)
                result.guards.push({ ...stripped(plugin), hooks });
            if (!strict) for (const item of names) refused.set(item, harness);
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
    result.off = result.off.map(stripped);
    result.plugins = withLimits(withoutTaken(result.plugins));
    return result;
}

const LOST_HOOKS =
    'Hooks that you approved in Codex CLI are missing with it, and check nothing here';

/** What is left of a plugin that isn't on: its agents, whose limits hold. */
const stripped = (plugin: BridgedPlugin): BridgedPlugin => ({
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
});

/** The hooks that the user approved, as ones that can't run. Only Codex CLI has approvals. */
const failing = (
    { harness, key, hooks }: BridgedPlugin,
    failure: string,
): HookDef[] => {
    const wayOut = `The user can turn ${key} off or remove it in ${NAMES[harness]}, or add "${harness}:${key}" to the option "disable" of the bridge.`;
    return hooks.flatMap((hook) =>
        hook.approval
            ? [{ ...hook, approval: { ...hook.approval, failure, wayOut } }]
            : [],
    );
};

function isDisabled(
    { harness, key, name }: Pick<BridgedPlugin, 'harness' | 'key' | 'name'>,
    disable: string[],
): boolean {
    return [name, key, key.split('@')[0] ?? key].some(
        (id) => disable.includes(id) || disable.includes(`${harness}:${id}`),
    );
}
