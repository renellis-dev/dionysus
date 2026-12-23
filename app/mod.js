'use strict';

// Install, check and remove the read-only bridge. Every path is a parameter so
// that the whole flow can be tested against a fake game folder.
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {execFileSync} = require('node:child_process');

const GAME = 'PUKEY_GODDESS_SHOT_TRICK', EXE = GAME + '-Win64-Shipping.exe';
const SHIPPING = '9c657b7870bdf0cb08d55b69c1507cf6adcf12938b225bd1109d7616cc5aa082';
const MOD = '0.8.0-dionysus-f1b';
// The proxy goes last on install and first on removal: the game never sees
// version.dll without the files it loads.
const FILES = ['dgr_bridge/Dgr.Solver.dll', 'dgr_bridge/Dgr.Ue5Probe.dll', 'dgr_bridge/Dgr.InProcessHost.dll',
  'dgr_bridge/Dgr.InProcessHost.deps.json', 'dgr_bridge/Dgr.InProcessHost.runtimeconfig.json', 'version.dll'];
const MARKER = 'dgr_bridge/f1b-root.txt';
const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const json = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));

function steamRoots() {
  const out = [];
  for (const [key, name] of [['HKCU\\Software\\Valve\\Steam', 'SteamPath'],
    ['HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam', 'InstallPath']]) {
    try {
      const text = execFileSync('reg.exe', ['query', key, '/v', name], {encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore']});
      const m = /REG_SZ\s+(.+?)\s*$/m.exec(text);
      if (m) out.push(path.normalize(m[1]));
    } catch {}
  }
  return [...new Set(out)];
}
function findGame(roots = steamRoots()) {
  const libraries = new Set(roots);
  for (const root of roots) {
    try {
      const text = fs.readFileSync(path.join(root, 'steamapps', 'libraryfolders.vdf'), 'utf8');
      for (const m of text.matchAll(/"path"\s+"([^"]+)"/g)) libraries.add(m[1].replace(/\\\\/g, '\\'));
    } catch {}
  }
  for (const lib of libraries) {
    const bin = path.join(lib, 'steamapps', 'common', GAME, GAME, 'Binaries', 'Win64');
    if (fs.existsSync(path.join(bin, EXE))) return bin;
  }
  return null;
}
function gameRunning() {
  try {
    const list = execFileSync('tasklist.exe', ['/FO', 'CSV', '/NH'], {encoding: 'utf8', windowsHide: true});
    return list.includes(GAME);
  } catch { return true; } // If we cannot tell, do not touch the game folder.
}
function hasDotnet(dirs = [process.env.DOTNET_ROOT, 'C:\\Program Files\\dotnet']) {
  return dirs.some(dir => {
    try { return fs.readdirSync(path.join(dir, 'shared', 'Microsoft.NETCore.App')).some(v => parseInt(v, 10) >= 8); }
    catch { return false; }
  });
}
// An installed bridge names the folder it reports to. Follow it, so that a
// second copy of the app adopts the first copy's installation.
function installedRoot(bin) {
  try {
    const root = fs.readFileSync(path.join(bin, MARKER), 'utf16le');
    return json(path.join(root, 'installed.json')).mod === MOD ? root : null;
  } catch { return null; }
}
function install({bin, root, payload, saves, running = gameRunning, shipping = SHIPPING}) {
  if (running()) throw Error('请先退出游戏，再安装模组。');
  if (sha(path.join(bin, EXE)) !== shipping)
    throw Error('游戏版本不是 1.0.2（1.0.2.3104）。为避免崩溃，没有安装任何东西。');
  if (root.length > 200) throw Error('用户目录路径太长，模组无法使用。');
  const taken = ['version.dll', 'dgr_bridge'].filter(f => fs.existsSync(path.join(bin, f)));
  if (taken.length) throw Error('游戏目录里已经有别的模组文件：' + taken.join('、') + '。请先卸载它，再来安装。');
  const hashes = json(path.join(payload, 'payload.json'));
  for (const f of FILES) if (sha(path.join(payload, f)) !== hashes[f]) throw Error('安装包文件损坏，请重新下载：' + f);

  fs.mkdirSync(path.join(root, 'logs'), {recursive: true});
  let backup = null;
  if (saves && fs.existsSync(saves)) {
    backup = path.join(root, 'backup', new Date().toISOString().replace(/[:.]/g, '-'));
    fs.cpSync(saves, backup, {recursive: true, errorOnExist: true, force: false});
  }
  const marker = Buffer.from(root, 'utf16le');
  const receipt = {mod: MOD, bin, backup, hashes: {...hashes, [MARKER]: createHash('sha256').update(marker).digest('hex')}};
  const file = path.join(root, 'installed.json');
  fs.writeFileSync(file, JSON.stringify(receipt, null, 2));
  try {
    fs.mkdirSync(path.join(bin, 'dgr_bridge'));
    fs.writeFileSync(path.join(bin, MARKER), marker, {flag: 'wx'});
    for (const f of FILES) {
      fs.copyFileSync(path.join(payload, f), path.join(bin, f), fs.constants.COPYFILE_EXCL);
      if (sha(path.join(bin, f)) !== hashes[f]) throw Error('写入校验失败：' + f);
    }
  } catch (err) {
    try { uninstall({root, running: () => false}); } catch {}
    throw err;
  }
  return receipt;
}
// Remove only files we wrote and that are still byte-identical.
function uninstall({root, running = gameRunning}) {
  if (running()) throw Error('请先退出游戏，再卸载模组。');
  const file = path.join(root, 'installed.json'), {mod, bin, hashes} = json(file);
  if (mod !== MOD) throw Error('安装记录不匹配。');
  const order = ['version.dll', MARKER, ...FILES.filter(f => f !== 'version.dll')];
  const here = order.filter(f => fs.existsSync(path.join(bin, f)));
  for (const f of here) if (sha(path.join(bin, f)) !== hashes[f].toLowerCase()) throw Error('这个文件被改过，没有删除任何东西：' + f);
  for (const f of here) fs.unlinkSync(path.join(bin, f));
  try { fs.rmdirSync(path.join(bin, 'dgr_bridge')); } catch {}
  fs.unlinkSync(file);
}
const saveFolder = () => path.join(process.env.USERPROFILE || '', 'AppData', 'LocalLow', 'AllianceArts', GAME);

module.exports = {findGame, hasDotnet, installedRoot, install, uninstall, gameRunning, saveFolder, GAME, EXE, FILES, MARKER, MOD};
