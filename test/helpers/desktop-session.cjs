'use strict'
const { app, BrowserWindow, ipcMain, protocol, session } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')

// 在加载业务模块前固定隔离目录，长时间运行时也不接触日常工作区。
const root = path.resolve(__dirname, '../..')
// Explicit opt-in for release checks. Test data and screenshots stay outside app.asar.
const staged = process.argv.includes('--shipped') && process.env.PRINTPRESS_TEST_UNPACKED
if (process.argv.includes('--shipped') && !staged) throw Error('未设置 PRINTPRESS_TEST_UNPACKED，无法验证试用包')
const appRoot = staged ? path.resolve(staged,'resources','app.asar') : root
if (staged) Object.defineProperty(process, 'resourcesPath', { value:path.dirname(appRoot) })
const load = name => require(path.join(appRoot,'electron',name + '.cjs'))
const tmp = fs.mkdtempSync(path.join(root, 'test', '.tmp-session-'))
process.env.PRINTPRESS_DATA_DIR = path.join(tmp, 'data')
delete process.env.PRINTPRESS_ASSET_DIR
app.setPath('userData', path.join(tmp, 'userData'))
app.disableHardwareAcceleration()
app.on('window-all-closed', () => {})
protocol.registerSchemesAsPrivileged([{ scheme:'pp', privileges:{ standard:true, secure:true, supportFetchAPI:true, corsEnabled:true, stream:true } }])

let win
const evaluate = code => win.webContents.executeJavaScript(code)
const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`)
const action = id => click('[data-testid="' + id + '"]')
const textButton = (selector, label) => evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].find(e => e.textContent.trim() === ${JSON.stringify(label)}).click()`)
const tab = label => textButton('.nav-label', label)
async function wait(code, timeout = 15000) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    if (await evaluate(code)) return
    await delay(25)
  }
  throw Error(code + '\n' + await evaluate('document.body.innerText.slice(-850)'))
}

async function open(width = 1280) {
  win = new BrowserWindow({ show:false, width, height:900, webPreferences:{
    preload:path.join(appRoot, 'electron/preload.cjs'), contextIsolation:true, sandbox:false, offscreen:true, backgroundThrottling:false,
  } })
  win.webContents.on('render-process-gone', (_event, details) => { console.error(details); app.exit(1) })
  await win.loadFile(path.join(appRoot, 'dist/index.html'))
  await wait("!!document.querySelector('td.cell')")
  return win
}

function run(test, timeout = 90000) {
  const timer = setTimeout(() => { console.error('desktop test timeout'); app.exit(1) }, timeout)
  function finish(code) {
    clearTimeout(timer)
    win?.destroy()
    app.exit(code)
  }
  app.whenReady().then(async () => {
    load('data-lock').acquireForHost()
    load('store').saveJson('settings', { onboarded:true, demoSeeded:true })
    load('media-protocol').registerMediaProtocol(session.defaultSession)
    load('ipc').registerIpc()
    ipcMain.handle('app:meta', () => ({ version:'test', links:{} }))
    await test()
  }).then(() => finish(0), err => { console.error(err); finish(1) })
}

module.exports = { tmp, root, load, run, open, click, action, tab, textButton, evaluate, wait, delay }
