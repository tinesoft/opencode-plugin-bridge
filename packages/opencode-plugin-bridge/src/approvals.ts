import type { Plugin } from '@opencode/plugin';
import { ownerOf } from './hooks/command.ts';
import { toolPrefix } from './mcp.ts';
import type { BridgedPlugin, McpServerDef } from './types.ts';

/**
 * Has opencode ask before each call of a tool for which Codex CLI would, also when a rule of the user allows it
 * or they once chose "always". A `deny` stays.
 */
export class Approvals {
    /**
     * By server, and by the plugin that has it. One stays when its plugin goes, or when another harness's copy of
     * that takes its place, since the server goes on for a while.
     */
    private readonly known = new Map<
        string,
        Map<string, McpServerDef['approval']>
    >();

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
        for (const plugin of plugins)
            for (const { id, approval } of plugin.mcpServers) {
                const all = this.known.get(id) ?? new Map();
                this.known.set(id, all.set(ownerOf(plugin), approval));
            }
    }

    /** Forgets the servers that opencode has stopped. */
    forget(plugins: BridgedPlugin[]): void {
        this.known.clear();
        this.follow(plugins, []);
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
        return [...this.known].some(([id, approvals]) => {
            const start = `${toolPrefix(id)}_`;
            if (!action.startsWith(start)) return false;
            const tool = action.slice(start.length);
            return [...approvals.values()].some(
                (approval) =>
                    approval &&
                    (Object.hasOwn(approval.tools, tool)
                        ? approval.tools[tool]
                        : approval.byDefault),
            );
        });
    }
}
