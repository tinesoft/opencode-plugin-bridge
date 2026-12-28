import type { BridgedPlugin } from '../types.ts';

/** How long to wait for one. opencode starts it as soon as the last has stopped, with others before it perhaps. */
const WAIT_MS = 3000;

type Tell = (plugins: BridgedPlugin[]) => void;

/**
 * Bridges that have stopped, by folder. The next one in a folder has the same map: opencode doesn't load this module
 * again for it. For another folder it can, or not. It stops a bridge before it starts the next one with other options.
 */
const waiting = new Map<string, Set<Tell>>();

/** Tells the bridges that have stopped in a folder which plugins are on now. */
export function startBridge(directory: string, plugins: BridgedPlugin[]): void {
    const all = waiting.get(directory);
    waiting.delete(directory);
    all?.forEach((tell) => tell(plugins));
}

/**
 * The plugins of the next bridge in a folder. Undefined when none has started in time: the user has removed the
 * bridge, or opencode ends.
 */
export function nextBridge(
    directory: string,
    ms = WAIT_MS,
): Promise<BridgedPlugin[] | undefined> {
    return new Promise((resolve) => {
        const all = waiting.get(directory) ?? new Set();
        waiting.set(directory, all.add(resolve));
        setTimeout(() => {
            all.delete(resolve);
            resolve(undefined);
        }, ms).unref();
    });
}
