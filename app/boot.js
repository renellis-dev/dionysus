'use strict';

// Entry point of the packaged build. Decide the source before main.js loads:
// main.js reads its configuration from the environment once.
const {app, dialog, shell} = require('electron');
const path = require('node:path');
const mod = require('./mod');

app.commandLine.appendSwitch('disable-background-networking');
const root = () => path.join(app.getPath('userData'), 'bridge');
const payload = path.join(__dirname, '..', 'mod', 'package');
const DOTNET = 'https://dotnet.microsoft.com/zh-cn/download/dotnet/8.0';

function live(dir) {
  process.env.DIONYSUS_START = 'watchf1b';
  process.env.DIONYSUS_F1B_ROOT = dir;
}
function demo() {
  process.env.DIONYSUS_START = 'replay';
  process.env.L0_DIR = path.join(__dirname, 'demo');
}
const ask = (message, detail, buttons, type = 'question') => dialog.showMessageBoxSync({
  type, title: '狄俄尼索斯', message, detail, buttons, defaultId: 0, cancelId: buttons.length - 1, noLink: true});

function setup() {
  const bin = mod.findGame();
  const ready = bin && mod.installedRoot(bin);
  if (ready) { live(ready); return true; }
  if (!bin) {
    const pick = ask('没有找到《酒鬼女神的酒诡》', '在这台电脑的 Steam 库里没有找到游戏。可以先看一段录好的演示。', ['看演示', '退出'], 'info');
    if (pick) return false;
    demo();
    return true;
  }
  const pick = ask('要让她看得见你的牌桌吗？',
    '需要在游戏目录里放一个读取牌局的模组。它会加载进游戏进程，桌宠只用它读牌局，不替你操作。\n\n' +
    '安装前会备份存档。以后可以右键托盘图标卸载。\n\n游戏目录：' + bin,
    ['安装模组', '先看演示', '退出']);
  if (pick === 2) return false;
  if (pick === 1) { demo(); return true; }
  if (!mod.hasDotnet()) {
    if (ask('还差一个微软的运行库', '模组需要 .NET 8 运行库（x64）。装好后再打开我。', ['打开下载页', '退出'], 'info') === 0) shell.openExternal(DOTNET);
    return false;
  }
  try {
    mod.install({bin, root: root(), payload, saves: mod.saveFolder()});
  } catch (err) {
    ask('没有装上', err.message, ['知道了'], 'error');
    return false;
  }
  ask('装好了', '请让桌宠开着，再启动游戏。进入牌局后她会自己开口。', ['好'], 'info');
  live(root());
  return true;
}
function remove() {
  const bin = mod.findGame(), dir = bin && mod.installedRoot(bin);
  if (!dir) return ask('没有找到模组', '游戏目录里没有本程序装的模组。', ['好'], 'info');
  if (ask('卸载模组？', '只删除本程序放进游戏目录的文件，不动存档。', ['卸载', '取消'])) return;
  try {
    mod.uninstall({root: dir});
    ask('卸载好了', '游戏目录已经恢复。', ['好'], 'info');
    app.quit();
  } catch (err) { ask('没有卸载', err.message, ['知道了'], 'error'); }
}
const again = () => { app.relaunch(); app.quit(); };

if (!app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(() => {
  if (!process.env.DIONYSUS_START && !setup()) return app.quit();
  if (process.env.DIONYSUS_START === 'replay' && !process.env.L0_DIR) demo();
  require('./main');
});
module.exports = {remove, again};
