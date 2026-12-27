import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
    cpSync,
    existsSync,
    readdirSync,
    readFileSync,
    realpathSync,
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, expect, it, vi } from 'vitest';
import { PACKAGE, Rig } from './rig.ts';

const NAME = 'opencode-plugin-bridge';
const rig = new Rig();
interface Manifest {
    name: string;
    version: string;
    dependencies?: Record<string, string>;
}
/** The packed bridge and all that it depends on, by name and version. */
const packages = new Map<
    string,
    Map<string, { manifest: Manifest; tarball: Buffer }>
>();

/** An npm registry that has only these, so that nothing comes from the internet. */
const registry = createServer((request, response) => {
    const [, name = '', version] =
        /^\/((?:@[^/]+\/)?[^/?]+)(?:\/-\/(.+)\.tgz)?/.exec(
            decodeURIComponent(request.url ?? ''),
        ) ?? [];
    const found = packages.get(name);
    if (!found) return void response.writeHead(404).end('{}');
    if (version) return void response.end(found.get(version)?.tarball);
    response.setHeader('content-type', 'application/json');
    response.end(
        JSON.stringify({
            name,
            'dist-tags': { latest: [...found.keys()].at(-1) },
            versions: Object.fromEntries(
                [...found].map(([version, { manifest, tarball }]) => [
                    version,
                    {
                        ...manifest,
                        devDependencies: undefined,
                        dist: {
                            tarball: `${address()}/${name}/-/${version}.tgz`,
                            integrity: `sha512-${createHash('sha512').update(tarball).digest('base64')}`,
                        },
                    },
                ]),
            ),
        }),
    );
});
const address = () =>
    `http://127.0.0.1:${(registry.address() as AddressInfo).port}`;

afterAll(() => {
    rig.stop();
    registry.close();
});

/** Packs what is in a folder, then what that depends on, as pnpm has it next to it. */
function pack(folder: string): void {
    const manifest: Manifest = JSON.parse(
        readFileSync(`${folder}/package.json`, 'utf8'),
    );
    const { name } = manifest;
    const isOwn = name === NAME;
    // The one in the repository is no release yet.
    if (isOwn) manifest.version = '0.1.0';
    const versions = packages.get(name) ?? new Map();
    if (versions.has(manifest.version)) return;
    const id = `${name.replace('/', '+')}@${manifest.version}`;
    rig.write(`packed/${id}/.keep`, '');
    const packed = `${rig.root}/packed/${id}`;
    // pnpm can make files with the same content one file with two names, on which npm fails silently.
    const copy = `${rig.root}/copies/${id}`;
    if (!isOwn) cpSync(folder, copy, { recursive: true });
    const options = ['pack', '--ignore-scripts', isOwn ? folder : copy];
    execFileSync('npm', options, { cwd: packed, stdio: 'pipe' });
    const file = readdirSync(packed).find((item) => item.endsWith('.tgz'));
    const tarball = readFileSync(`${packed}/${file}`);
    packages.set(name, versions.set(manifest.version, { manifest, tarball }));
    for (const dependency of Object.keys(manifest.dependencies ?? {})) {
        let at = folder;
        while (!existsSync(`${at}/node_modules/${dependency}`)) {
            if (at === path.dirname(at))
                throw new Error(`${name} lacks ${dependency}`);
            at = path.dirname(at);
        }
        pack(realpathSync(`${at}/node_modules/${dependency}`));
    }
}

it('installs in a project and for every project, and loads by its npm name', async () => {
    pack(PACKAGE);
    await new Promise<void>((resolve) =>
        registry.listen(0, '127.0.0.1', resolve),
    );
    rig.write('home/.npmrc', `registry=${address()}/\n`);

    rig.write(
        'plugin/skills/greet/SKILL.md',
        '---\ndescription: Greets\n---\nhi\n',
    );
    rig.write('home/.claude/plugins/installed_plugins.json', {
        version: 2,
        plugins: {
            'alpha@m': [{ scope: 'user', installPath: `${rig.root}/plugin` }],
        },
    });
    rig.write('home/.claude/settings.json', {
        enabledPlugins: { 'alpha@m': true },
    });
    const file = '.opencode/opencode.json';
    expect(await rig.bridge('install', '--project')).toContain(
        `${rig.project}/${file}`,
    );
    const plugins = { plugins: [NAME] };
    const read = (name: string) => JSON.parse(readFileSync(name, 'utf8'));
    expect(read(`${rig.project}/${file}`)).toEqual(plugins);
    await rig.bridge('install', '--global');
    const own = `${rig.root}/home/.config/opencode/opencode.json`;
    expect(read(own)).toEqual(plugins);

    // This replaces the user's own config, so the bridge comes from the project's.
    await rig.startOpencode(NAME, { plugins: [] });
    await vi.waitFor(
        async () => expect(await rig.skills()).toEqual(['alpha:greet']),
        { timeout: 60_000, interval: 200 },
    );
});
