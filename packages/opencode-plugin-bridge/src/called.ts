import type { Plugin } from '@opencode/plugin';
import { toolPrefix } from './mcp.ts';

export type ToolInfo = Pick<
    Awaited<ReturnType<Plugin.Context['tool']['list']>>[number],
    'name' | 'options'
>;

const dotted = ({ name, options }: ToolInfo) =>
    [options?.namespace, name].filter(Boolean).join('.');

/**
 * The tool that a call is for. The model can call one of a namespace by a name of its own, such as
 * `opencode.session.create` or `srv_tool`: opencode runs it, but gives hooks no information then.
 */
export async function calledTool(
    ctx: Plugin.Context,
    called: string,
    info: ToolInfo | undefined,
): Promise<ToolInfo | undefined> {
    return (
        info ??
        (await ctx.tool.list()).find(
            (item) => item.id === toolPrefix(called) || dotted(item) === called,
        )
    );
}

/**
 * What the rules can call a tool. One in a namespace can share its permission with others, such as
 * `edit`.
 */
export async function actionsOf(
    ctx: Plugin.Context,
    called: string,
    info: ToolInfo | undefined,
): Promise<string[]> {
    const tool = await calledTool(ctx, called, info);
    if (!tool) return [toolPrefix(called)];
    const id = toolPrefix(dotted(tool));
    const { namespace, permission = id } = tool.options ?? {};
    return namespace ? [permission, id] : [permission];
}
