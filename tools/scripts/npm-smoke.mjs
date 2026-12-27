// Packs the npm package, installs it in an empty project and checks both entry points: the plugin
// opencode imports and the `opencode-plugin-bridge` command. Needs a build first.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const PACKAGE = path.resolve('packages/opencode-plugin-bridge');
const temp = mkdtempSync(path.join(tmpdir(), 'bridge-smoke-'));
// These point at the real stores whatever HOME says; the devcontainer sets the first.
const env = { ...process.env, HOME: temp, USERPROFILE: temp };
for (const name of [
    'CLAUDE_CONFIG_DIR',
    'CLAUDE_CODE_PLUGIN_CACHE_DIR',
    'COPILOT_HOME',
    'CODEX_HOME',
])
    delete env[name];
// npm is a .cmd on Windows, which only a shell can start. Every argument is a fixed word or quoted.
const npm = (...args) =>
    execFileSync('npm', args, {
        cwd: temp,
        encoding: 'utf8',
        shell: process.platform === 'win32',
        env,
        stdio: ['ignore', 'pipe', 'inherit'],
    });

try {
    writeFileSync(path.join(temp, 'package.json'), '{"private":true}');
    npm('pack', process.platform === 'win32' ? `"${PACKAGE}"` : PACKAGE);
    const tarball = readdirSync(temp).find((name) => name.endsWith('.tgz'));
    const files = execFileSync('tar', ['-tzf', tarball], {
        cwd: temp,
        encoding: 'utf8',
    });
    for (const file of [
        'dist/index.js',
        'dist/cli.js',
        'README.md',
        'LICENSE',
        'THIRD_PARTY_NOTICES.md',
    ])
        if (!files.includes(`package/${file}`))
            throw new Error(`the tarball lacks ${file}`);
    npm('install', '--no-audit', '--no-fund', `./${tarball}`);
    const id = execFileSync(
        process.execPath,
        [
            '--input-type=module',
            '-e',
            "console.log((await import('opencode-plugin-bridge')).default.id)",
        ],
        { cwd: temp, encoding: 'utf8' },
    ).trim();
    if (id !== 'opencode-plugin-bridge')
        throw new Error(`unexpected plugin id: ${id}`);
    const output = npm('exec', '--', 'opencode-plugin-bridge', 'list');
    if (
        !output.includes(
            'No Claude Code, Copilot CLI or Codex CLI plugins found.',
        )
    )
        throw new Error(`unexpected list output: ${output}`);
    console.log(`smoke:npm: ${tarball} installs and runs`);
} finally {
    rmSync(temp, { recursive: true, force: true });
}
