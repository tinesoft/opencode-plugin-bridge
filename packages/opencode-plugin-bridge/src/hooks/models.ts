import type { Plugin } from '@opencode/plugin';
import type { HookDef } from '../types.ts';

type Context = Plugin.Context;
type Agent = Awaited<ReturnType<Context['agent']['list']>>['data'][number];

/** A model, as opencode names one. */
export interface ModelRef {
    providerID: string;
    id: string;
}

/** opencode's own provider. Its free models are there although the user never chose them. */
const OWN_PROVIDER = 'opencode';

const refOf = (model: { providerID: string; id: string }): ModelRef => ({
    providerID: String(model.providerID),
    id: String(model.id),
});

/** The agent that a session runs with. */
export async function agentOf(
    ctx: Context,
    sessionID: string,
): Promise<Agent | undefined> {
    const { agent } = await ctx.session.get({ sessionID: sessionID as never });
    const { data } = await ctx.agent.list();
    // opencode lists its default first.
    return agent === undefined ? data[0] : data.find(({ id }) => id === agent);
}

/**
 * The model that a hook names, if exactly one of the user's own providers has it. Else the session's:
 * what a hook checks goes to no provider that the user didn't choose.
 */
export async function modelFor(
    ctx: Context,
    { handler }: HookDef,
    sessionID: string | undefined,
): Promise<ModelRef> {
    if (typeof handler.model === 'string' && handler.model) {
        const { data } = await ctx.model.list();
        const found = data.filter(
            ({ id, providerID }) =>
                String(id) === handler.model &&
                String(providerID) !== OWN_PROVIDER,
        );
        const [only] = found;
        if (only && found.length === 1) return refOf(only);
    }
    const model =
        sessionID === undefined ? undefined : await modelOf(ctx, sessionID);
    // opencode would take one of its own free models then.
    if (!model) throw new Error('you have chosen no model that it could ask');
    return model;
}

/**
 * The model that the user chose for a session: its own, else that of its agent, else their default. One
 * of the last two that isn't there is passed over, as in opencode. Without any, opencode picks one. That
 * only counts once the session runs on it, and not when it is one of opencode's own, which the user may
 * not even know of.
 */
async function modelOf(
    ctx: Context,
    sessionID: string,
): Promise<ModelRef | undefined> {
    const session = { sessionID: sessionID as never };
    const { model } = await ctx.session.get(session);
    const { data } = await ctx.model.list();
    const isThere = (ref: ModelRef) =>
        data.some(
            ({ providerID, id, enabled }) =>
                String(providerID) === ref.providerID &&
                String(id) === ref.id &&
                enabled,
        );
    // opencode doesn't run the session on another one either.
    if (model && !isThere(refOf(model)))
        throw new Error('the model of the session is not there');
    if (model) return refOf(model);
    for (const find of [
        async () => (await agentOf(ctx, sessionID))?.model,
        () => defaultModel(ctx),
    ]) {
        const chosen = await find();
        if (chosen && isThere(refOf(chosen))) return refOf(chosen);
    }
    const last = (await ctx.session.context(session)).findLast(
        (message) => message.type === 'assistant',
    );
    return last && String(last.model.providerID) !== OWN_PROVIDER
        ? refOf(last.model)
        : undefined;
}

/**
 * The user's default model, if they have set one: `ctx.model.default()` gives one of opencode's
 * otherwise. A transform that is there from the start runs before opencode has read their choice.
 */
async function defaultModel(ctx: Context): Promise<ModelRef | undefined> {
    let found: ModelRef | undefined;
    const look = await ctx.model.transform((editor) => {
        const { providerID, modelID } = editor.default.get() ?? {};
        found = providerID && modelID ? { providerID, id: modelID } : found;
    });
    await look.dispose();
    return found;
}
