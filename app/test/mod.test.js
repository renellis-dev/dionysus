'use strict';
const test = require('node:test'), assert = require('node:assert'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {createHash} = require('node:crypto');
const mod = require('../mod');
const payload = path.join(__dirname, '../../mod/package');
const sha = b => createHash('sha256').update(b).digest('hex');
function fake(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dio-'));
  t.after(() => fs.rmSync(dir, {recursive: true}));
  const steam = path.join(dir, 'Steam'), lib = path.join(dir, 'Lib'), saves = path.join(dir, 'saves'), root = path.join(dir, '用户 数据', 'bridge');
  const bin = path.join(lib, 'steamapps/common', mod.GAME, mod.GAME, 'Binaries/Win64');
  for (const d of [path.join(steam, 'steamapps'), bin, saves]) fs.mkdirSync(d, {recursive: true});
  fs.writeFileSync(path.join(steam, 'steamapps/libraryfolders.vdf'), `"libraryfolders"{"0"{"path" "${steam}"}"1"{"path" "${lib}"}}`);
  fs.writeFileSync(path.join(bin, mod.EXE), 'exe'); fs.writeFileSync(path.join(saves, 'GameData.sav'), 'save');
  const list = () => fs.readdirSync(bin, {recursive: true}).sort();
  return {steam, bin, saves, root, list, opt: {bin, root, payload, saves, running: () => false, shipping: sha('exe')}};
}
test('finds the game in a second library', t => { const f = fake(t); assert.equal(mod.findGame([f.steam]), f.bin); assert.equal(mod.findGame([]), null); });
test('installs, is found again, and uninstalls to the original tree', t => {
  const f = fake(t), before = f.list();
  const r = mod.install(f.opt);
  assert.equal(mod.installedRoot(f.bin), f.root);
  assert.equal(fs.readFileSync(path.join(f.bin, mod.MARKER)).toString('utf16le'), f.root);
  assert.equal(fs.readFileSync(path.join(r.backup, 'GameData.sav'), 'utf8'), 'save');
  assert.ok(fs.existsSync(path.join(f.root, 'logs')));
  mod.uninstall({root: f.root, running: () => false});
  assert.deepEqual(f.list(), before); assert.equal(mod.installedRoot(f.bin), null);
});
test('refuses a running game, another version and another mod, and writes nothing', t => {
  const f = fake(t), before = f.list();
  assert.throws(() => mod.install({...f.opt, running: () => true}), /退出游戏/);
  assert.throws(() => mod.install({...f.opt, shipping: 'x'}), /版本/);
  assert.deepEqual(f.list(), before);
  fs.writeFileSync(path.join(f.bin, 'version.dll'), 'other');
  assert.throws(() => mod.install(f.opt), /别的模组/);
  assert.equal(fs.readFileSync(path.join(f.bin, 'version.dll'), 'utf8'), 'other');
  assert.ok(!fs.existsSync(path.join(f.root, 'installed.json')));
});
test('a changed file stops removal before anything is deleted', t => {
  const f = fake(t); mod.install(f.opt);
  fs.appendFileSync(path.join(f.bin, 'dgr_bridge/Dgr.Solver.dll'), 'x');
  const before = f.list();
  assert.throws(() => mod.uninstall({root: f.root, running: () => false}), /被改过/);
  assert.deepEqual(f.list(), before);
});
