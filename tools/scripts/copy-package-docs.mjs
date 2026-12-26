// Copies the root README and licence files into a package, so they ship in its npm tarball.
// Usage: node tools/scripts/copy-package-docs.mjs <package-dir>
import { copyFileSync } from 'node:fs';
import path from 'node:path';

const target = process.argv[2];
if (!target) {
    console.error(
        'usage: node tools/scripts/copy-package-docs.mjs <package-dir>',
    );
    process.exit(2);
}
for (const file of ['README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md'])
    copyFileSync(file, path.join(target, file));
