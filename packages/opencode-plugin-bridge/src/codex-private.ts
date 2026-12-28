/** Variables that Codex CLI hands on to no program that it starts, not even when a server names them. */
const PRIVATE =
    /^(?:CODEX_EXEC_SERVER_NOISE_AUTH_TOKEN|NODE_REPL_AUTH_TOKEN|CODEX_GUARDIAN_DECISIONS_API_KEY|OPENAI_(?:FEDERATION_RULE_ID|IDENTITY_TOKEN_FILE|IDENTITY_TOKEN_SOURCE|SPIFFE_AUDIENCE|SPIFFE_ID|WORKLOAD_IDENTITY_CONTEXT))$/i;

export const isPrivate = (name: string): boolean => PRIVATE.test(name);

export const withoutPrivate = <Value>(
    env: Record<string, Value>,
): Record<string, Value> =>
    Object.fromEntries(
        Object.entries(env).filter(([name]) => !isPrivate(name)),
    );
