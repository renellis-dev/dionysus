// Build the portable Windows folder.
//   cd app && npm ci && cd .. && npm i --no-save resedit@2
//   node tools/package.mjs <electron win32-x64 dist folder> <output folder>
import fs from 'node:fs'
import path from 'node:path'
import {execFileSync} from 'node:child_process'
import {createRequire} from 'node:module'
import * as ResEdit from 'resedit'

const root = path.resolve(import.meta.dirname, '..'), [dist, target] = process.argv.slice(2).map(p => path.resolve(p))
if (!target) throw Error('usage: package.mjs <electron dist> <output folder>')
if (fs.existsSync(target)) throw Error('output folder already exists: ' + target)
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'))).version
execFileSync(process.execPath, ['build.js'], {cwd: path.join(root, 'app'), stdio: 'inherit'})

fs.cpSync(dist, target, {recursive: true, filter: f => !/default_app\.asar$/.test(f)})
fs.rmSync(path.join(target, 'electron.exe'))
for (const f of fs.readdirSync(path.join(target, 'locales')))
  if (!/^(en-US|zh-CN|zh-TW|ja)\.pak$/.test(f)) fs.rmSync(path.join(target, 'locales', f))
const exe = ResEdit.NtExecutable.from(fs.readFileSync(path.join(dist, 'electron.exe')))
const res = ResEdit.NtExecutableResource.from(exe)
const icon = ResEdit.Data.IconFile.from(fs.readFileSync(path.join(root, 'tools/icon.ico')))
for (const g of ResEdit.Resource.IconGroupEntry.fromEntries(res.entries))
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, g.id, g.lang, icon.icons.map(i => i.data))
const info = ResEdit.Resource.VersionInfo.fromEntries(res.entries)[0]
info.setFileVersion(version + '.0')
info.setProductVersion(version + '.0')
info.setStringValues(info.getAllLanguagesForStringValues()[0], {FileDescription: '狄俄尼索斯', ProductName: '狄俄尼索斯',
  CompanyName: '', InternalName: 'Dionysus', OriginalFilename: 'Dionysus.exe', LegalCopyright: 'Fan work. MIT code.'})
info.outputToResourceEntries(res.entries)
res.outputResource(exe)
fs.writeFileSync(path.join(target, 'Dionysus.exe'), Buffer.from(exe.generate()))

// Ship exactly what the program reads, found by following its requires.
const dest = path.join(target, 'resources', 'app')
const put = f => fs.cpSync(path.join(root, f), path.join(dest, f), {recursive: true})
const seen = new Set(), queue = ['app/boot.js', 'app/main.js', 'app/preload.js', 'app/prepare.js', 'app/follow.js']
while (queue.length) {
  const f = path.normalize(queue.pop())
  if (seen.has(f)) continue
  seen.add(f)
  if (!/\.m?js$/.test(f)) continue
  for (const m of fs.readFileSync(path.join(root, f), 'utf8').matchAll(/(?:require\(|require\.resolve\(|from\s+)\s*['"](\.[^'"]+)['"]/g)) {
    const base = path.join(path.dirname(f), m[1])
    const hit = ['', '.js', '.json', '/index.js'].map(e => base + e).find(p => {
      const s = fs.statSync(path.join(root, p), {throwIfNoEntry: false})
      return s?.isFile()
    })
    if (hit) queue.push(hit)
  }
}
// pairs.js hashes these by name.
for (const f of ['local/rules.json', 'local/abilities.json', 'local/souls.json', 'opt/first-life.json', 'opt/h3/decisions.js']) seen.add(f)
for (const f of seen) put(f)
for (const f of ['app/.build', 'app/demo', 'persona', 'mod/package', 'mod/src/LICENSE']) put(f)
const ws = path.dirname(createRequire(path.join(root, 'app/main.js')).resolve('ws/package.json'))
fs.cpSync(ws, path.join(dest, 'node_modules/ws'), {recursive: true})
fs.writeFileSync(path.join(dest, 'package.json'), JSON.stringify({name: 'dionysus', productName: 'Dionysus', version, main: 'app/boot.js'}, null, 2))
for (const f of ['LICENSE', 'ASSETS-LICENSE.md', 'THIRD-PARTY.md']) fs.copyFileSync(path.join(root, f), path.join(target, f === 'LICENSE' ? 'LICENSE-Dionysus.txt' : f))
fs.copyFileSync(path.join(root, 'tools/使用说明.txt'), path.join(target, '使用说明.txt'))
fs.copyFileSync(path.join(root, 'Dionysus.html'), path.join(target, '手动求解器.html'))
console.log('done', target)
