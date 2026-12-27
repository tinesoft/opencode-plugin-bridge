import type { BridgedPlugin, HttpLimits } from '../types.ts';

/** Whether a settings file turns hooks off. Anything but `false` does: a misspelt switch is one too. */
export const turnsHooksOff = ({ disableAllHooks }: Record<string, unknown>) =>
    disableAllHooks !== undefined &&
    disableAllHooks !== null &&
    disableAllHooks !== false;

/** What is left of a plugin's hooks when settings turn them off. */
export function withoutHooks(
    { hooks }: Pick<BridgedPlugin, 'hooks'>,
    reason: string,
): Pick<BridgedPlugin, 'hooks' | 'skippedHooks'> {
    return {
        hooks: [],
        skippedHooks: [...new Set(hooks.map(({ event }) => event))].map(
            (id) => ({ id, reason }),
        ),
    };
}

/**
 * What the settings allow an `http` hook. The user's and the managed lists are joined, as in Claude Code.
 * A repository's would be there too; here it can only take away (ADR 0002).
 */
export function httpLimits(
    own: Record<string, unknown>[],
    repositories: Record<string, unknown>[],
): HttpLimits {
    const lists = (name: string) => {
        const read = (settings: Record<string, unknown>[]) =>
            settings
                .map((item) => item[name])
                .filter((value) => value !== undefined && value !== null)
                // One that can't be read allows nothing.
                .map((value) =>
                    Array.isArray(value) ? value.map(String) : [],
                );
        const mine = read(own);
        return [...(mine.length ? [mine.flat()] : []), ...read(repositories)];
    };
    return {
        urls: lists('allowedHttpHookUrls'),
        variables: lists('httpHookAllowedEnvVars'),
    };
}
