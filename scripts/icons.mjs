// Genera build/icon.png y build/icon.ico desde build/icon.svg con el propio Electron. Sin dependencias extra.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'

const SIZES = [16, 24, 32, 48, 64, 128, 256]
const root = resolve(import.meta.dirname, '..')
const work = mkdtempSync(join(tmpdir(), 'trama-icon-'))
const script = join(work, 'main.cjs')
writeFileSync(script, `const { app, BrowserWindow } = require('electron'); const fs = require('fs');
app.whenReady().then(async () => {
  const w = new BrowserWindow({ show: false, webPreferences: { offscreen: true } })
  await w.loadURL('data:text/html,<body></body>')
  const svg = ${JSON.stringify(readFileSync(join(root, 'build/icon.svg'), 'utf8'))}
  for (const s of [${[...SIZES, 512]}]) {
    const url = await w.webContents.executeJavaScript('(async()=>{const i=new Image();i.src="data:image/svg+xml;base64,"+btoa(' + JSON.stringify(svg) + ');await i.decode();const c=document.createElement("canvas");c.width=c.height=' + s + ';c.getContext("2d").drawImage(i,0,0,' + s + ',' + s + ');return c.toDataURL("image/png")})()')
    fs.writeFileSync(${JSON.stringify(work)} + '/' + s + '.png', Buffer.from(url.split(',')[1], 'base64'))
  }
  app.quit()
})`)
const electron = createRequire(import.meta.url)('electron')
const run = spawnSync(electron, [script, '--no-sandbox', '--disable-gpu', `--user-data-dir=${join(work, 'data')}`], { stdio: 'inherit' })
if (run.status !== 0) process.exit(run.status ?? 1)
const images = SIZES.map((s) => readFileSync(join(work, `${s}.png`)))
const header = Buffer.alloc(6 + 16 * SIZES.length)
header.writeUInt16LE(1, 2); header.writeUInt16LE(SIZES.length, 4)
let offset = header.length
SIZES.forEach((size, i) => {
  const at = 6 + 16 * i
  header[at] = size % 256; header[at + 1] = size % 256
  header.writeUInt16LE(1, at + 4); header.writeUInt16LE(32, at + 6); header.writeUInt32LE(images[i].length, at + 8); header.writeUInt32LE(offset, at + 12)
  offset += images[i].length
})
writeFileSync(join(root, 'build/icon.ico'), Buffer.concat([header, ...images]))
writeFileSync(join(root, 'build/icon.png'), readFileSync(join(work, '512.png')))
rmSync(work, { recursive: true, force: true })
