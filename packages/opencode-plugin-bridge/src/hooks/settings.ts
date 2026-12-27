import type { BridgedPlugin } from '../types.ts';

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
