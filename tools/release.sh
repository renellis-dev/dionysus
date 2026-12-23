#!/usr/bin/env bash
# Test, build and zip the Windows package from a clean checkout. Runs on Linux; used by CI.
set -euo pipefail
cd "$(dirname "$0")/.."
(cd app && npm ci --no-audit --no-fund --ignore-scripts && npm test)
npm i --no-save --no-audit --no-fund resedit@2.0.3
rm -rf dist && mkdir -p dist
# @electron/get checks the archive against Electron's published SHA-256 list.
(cd app && node - > ../dist/electron.path <<'JS'
const {version} = require('electron/package.json');
import('@electron/get').then(g => g.downloadArtifact({version, artifactName: 'electron', platform: 'win32', arch: 'x64',
  checksums: require('electron/checksums.json')})).then(p => console.log(p));
JS
)
python3 - <<'PY'
import os, subprocess, zipfile, hashlib
src = open('dist/electron.path').read().strip()
zipfile.ZipFile(src).extractall('dist/electron')
subprocess.run(['node', 'tools/package.mjs', 'dist/electron', 'dist/Dionysus'], check=True)
out = 'dist/Dionysus-win-x64.zip'
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as z:
    for d, _, files in os.walk('dist/Dionysus'):
        for f in sorted(files):
            p = os.path.join(d, f)
            z.write(p, os.path.relpath(p, 'dist'))
sha = hashlib.sha256(open(out, 'rb').read()).hexdigest()
notes = open('tools/release-notes.md', encoding='utf-8').read().replace('{{SHA256}}', sha)
open('dist/notes.md', 'w', encoding='utf-8').write(notes)
print(sha, out)
PY
