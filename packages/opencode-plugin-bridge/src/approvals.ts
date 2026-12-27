import type { Plugin } from '@opencode/plugin';
import { toolPrefix } from './mcp.ts';
import type { BridgedPlugin, McpServerDef } from './types.ts';

/**
 * Has opencode ask before each call of a tool for which Codex CLI would, also when a rule of the user allows it
 * or they once chose "always". A `deny` stays.
 */
export async function askForTools(
    ctx: Plugin.Context,
    /** Those whose servers opencode has. */
    plugins: () => BridgedPlugin[],
    /** The servers that the user configured in opencode. Only their rules count for these. */
    configured: () => string[],
): Promise<void> {
    // By the start of its tools' names. One stays when its plugin goes: the server goes on for a while.
    const known = new Map<string, McpServerDef['approval']>();
    const follow = () => {
        for (const name of configured()) known.delete(`${toolPrefix(name)}_`);
        for (const { mcpServers } of plugins())
            for (const { id, approval } of mcpServers)
                known.set(`${toolPrefix(id)}_`, approval);
    };
    await ctx.permission.hook('evaluate', (event) => {
        follow();
        if (event.effect !== 'allow') return;
        for (const [start, approval] of known) {
            if (!approval || !event.action.startsWith(start)) continue;
            const { byDefault, tools } = approval;
            const tool = event.action.slice(start.length);
            if (Object.hasOwn(tools, tool) ? tools[tool] : byDefault)
                event.effect = 'ask';
        }
    });
}
