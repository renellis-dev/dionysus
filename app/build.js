'use strict';

const fs = require('node:fs');
const path = require('node:path');
const modules = process.env.DIONYSUS_WIN_DEPS_DIR
  ? path.join(process.env.DIONYSUS_WIN_DEPS_DIR, 'node_modules')
  : path.join(__dirname, process.env.DIONYSUS_WIN_DEPS === '1' ? '.cache/windows' : '', 'node_modules');
const esbuild = require(path.join(modules, 'esbuild'));
const dest = path.join(__dirname, '.build');
fs.mkdirSync(dest, {recursive: true});
esbuild.buildSync({
  absWorkingDir: __dirname,
  entryPoints: ['ui/renderer.mjs'],
  bundle: true,
  outfile: '.build/renderer.js',
  loader: {'.iki': 'text'},
  alias: Object.fromEntries(['@ikijs/engine', '@ikijs/format'].map(id => [id, path.join(modules, id)])),
  legalComments: 'inline'
});
for (const f of ['index.html', 'style.css']) fs.copyFileSync(path.join(__dirname, 'ui', f), path.join(dest, f));
fs.cpSync(path.join(__dirname, '../rig/out-I/assets'), path.join(dest, 'assets'), {recursive: true});
fs.cpSync(path.join(__dirname, 'ui/fonts'), path.join(dest, 'fonts'), {recursive: true});
