import { isRecord } from './frontmatter.ts';

export interface Options {
    /** Load Claude Code plugins. */
    claude: boolean;
    /** Load Copilot CLI plugins. */
    copilot: boolean;
    skills: boolean;
    commands: boolean;
    /** Run the shell commands a skill or command embeds, when the user starts it. */
    shell: boolean;
    /** Plugins to leave out: `name`, `name@marketplace`, or either after `claude:` or `copilot:`. */
    disable: string[];
}

export const DEFAULTS: Options = {
    claude: true,
    copilot: true,
    skills: true,
    commands: true,
    shell: true,
    disable: [],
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
        } else if (
            key === 'claude' ||
            key === 'copilot' ||
            key === 'skills' ||
            key === 'commands' ||
            key === 'shell'
        ) {
            if (typeof item !== 'boolean')
                throw new Error(`option "${key}" must be true or false`);
            options[key] = item;
        } else {
            throw new Error(`unknown option "${key}"`);
        }
    }
    return options;
}
