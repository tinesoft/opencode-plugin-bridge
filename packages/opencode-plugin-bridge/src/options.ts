import { isRecord } from './frontmatter.ts';
import { printable } from './printable.ts';

export interface Options {
    /** Load Claude Code plugins. */
    claude: boolean;
    /** Load Copilot CLI plugins. */
    copilot: boolean;
    /** Load Codex CLI plugins. */
    codex: boolean;
    skills: boolean;
    commands: boolean;
    agents: boolean;
    /** Start the plugins' MCP servers. */
    mcp: boolean;
    /** Run the plugins' hooks. */
    hooks: boolean;
    /** Run the shell commands a skill or command embeds, when the user starts it. */
    shell: boolean;
    /** Plugins to leave out: `name`, `name@marketplace`, or either after `claude:`, `copilot:` or `codex:`. */
    disable: string[];
    /** Sensitive `userConfig` values, by plugin key and name (docs/adr/0004). */
    userConfig: Record<string, Record<string, unknown>>;
}

export const DEFAULTS: Options = {
    claude: true,
    copilot: true,
    codex: true,
    skills: true,
    commands: true,
    agents: true,
    mcp: true,
    hooks: true,
    shell: true,
    disable: [],
    userConfig: {},
};

/**
 * Reads the options opencode passes to the plugin. A value of the wrong type throws rather than
 * falling back: a misspelt off switch must not leave a plugin on.
 */
export function readOptions(value: unknown): Options {
    if (value === undefined || value === null) return DEFAULTS;
    if (!isRecord(value)) throw new Error('options must be an object');
    const options: Options = { ...DEFAULTS };
    for (const [key, item] of Object.entries(value)) {
        if (key === 'disable') {
            if (
                !Array.isArray(item) ||
                !item.every((name) => typeof name === 'string')
            )
                throw new Error(
                    'option "disable" must be a list of plugin names',
                );
            options.disable = item;
        } else if (key === 'userConfig') {
            if (!isRecord(item) || !Object.values(item).every(isValues))
                throw new Error(
                    'option "userConfig" must hold, by plugin key, an object of texts, numbers or booleans',
                );
            options.userConfig = item as Options['userConfig'];
        } else if (
            key === 'claude' ||
            key === 'copilot' ||
            key === 'codex' ||
            key === 'skills' ||
            key === 'commands' ||
            key === 'agents' ||
            key === 'mcp' ||
            key === 'hooks' ||
            key === 'shell'
        ) {
            if (typeof item !== 'boolean')
                throw new Error(`option "${key}" must be true or false`);
            options[key] = item;
        } else {
            throw new Error(`unknown option "${printable(key)}"`);
        }
    }
    return options;
}

function isValues(value: unknown): boolean {
    return (
        isRecord(value) &&
        Object.values(value).every((item) =>
            ['string', 'number', 'boolean'].includes(typeof item),
        )
    );
}
