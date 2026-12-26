// Adapted from claude-4-opencode (MIT, Copyright (c) 2026 Heretek-AI). See THIRD_PARTY_NOTICES.md.
import path from 'node:path';
import type { BridgedPlugin } from './types.ts';

const PATTERN =
    /\$\{(?:(CLAUDE_|COPILOT_|)PLUGIN_(ROOT|DATA)|CLAUDE_(PROJECT_DIR|SKILL_DIR)|user_config\.([A-Za-z_][A-Za-z0-9_]*))\}/g;

/**
 * Fills in the path and `user_config` references a harness resolves in skill and command text.
 * A reference with no value stays as written, so the gap is visible.
 */
export function substitute(
    text: string,
    plugin: Pick<BridgedPlugin, 'root' | 'dataDir' | 'userConfig'>,
    projectDir: string,
    file?: string,
): string {
    return text.replace(
        PATTERN,
        (whole, _prefix, plugged, claude, key: string | undefined) => {
            if (plugged === 'ROOT') return plugin.root;
            if (plugged === 'DATA') return plugin.dataDir;
            if (claude === 'PROJECT_DIR') return projectDir;
            if (claude === 'SKILL_DIR')
                return file === undefined ? whole : path.dirname(file);
            const value =
                key === undefined ? undefined : plugin.userConfig[key];
            return value === undefined || value === null
                ? whole
                : String(value);
        },
    );
}
