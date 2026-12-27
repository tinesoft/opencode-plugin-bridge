import type { Plugin } from '@opencode/plugin';
import { toolPrefix } from './mcp.ts';
import type { BridgedPlugin, McpServerDef } from './types.ts';

/**
 * Has opencode ask before each call of a tool for which Codex CLI would, also when a rule of the user allows it
 * or they once chose "always". A `deny` stays.
 */
export class Approvals {
    /** By server. One stays when its plugin goes, since the server goes on for a while. */
    private readonly known = new Map<string, McpServerDef['approval']>();

    /** Takes over what the plugins say now, before opencode gets their servers. */
    follow(
        /** Without the servers that opencode doesn't get. */
        plugins: BridgedPlugin[],
        /** The servers that the user configured in opencode. Only opencode's rules count for these. */
        configured: string[],
    ): void {
        const own = new Set(configured.map(toolPrefix));
        for (const id of this.known.keys())
            if (own.has(toolPrefix(id))) this.known.delete(id);
        for (const { mcpServers } of plugins)
            for (const { id, approval } of mcpServers)
                this.known.set(id, approval);
    }

    /** Forgets the servers that opencode has stopped. */
    forget(plugins: BridgedPlugin[]): void {
        const kept = new Set(
            plugins.flatMap(({ mcpServers }) => mcpServers.map(({ id }) => id)),
        );
        for (const id of this.known.keys())
            if (!kept.has(id)) this.known.delete(id);
    }

    async register(ctx: Plugin.Context): Promise<void> {
        await ctx.permission.hook('evaluate', (event) => {
            if (event.effect === 'allow' && this.asks(event.action))
                event.effect = 'ask';
        });
    }

    /**
     * Whether the user has to be asked before each call of a tool, whoever makes it. Of servers whose names opencode
     * writes alike, one that asks is enough.
     */
    asks(action: string): boolean {
        return [...this.known].some(([id, approval]) => {
            const start = `${toolPrefix(id)}_`;
            if (!approval || !action.startsWith(start)) return false;
            const { byDefault, tools } = approval;
            const tool = action.slice(start.length);
            return Object.hasOwn(tools, tool) ? tools[tool] : byDefault;
        });
    }
}
