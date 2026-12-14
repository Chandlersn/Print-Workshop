'use strict'
const { app, BrowserWindow, ipcMain, protocol, session } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(process.env.PRINTPRESS_REVIEW_CODE || path.join(__dirname,'..'))
const temp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'pp-workflow-ui-'))
process.env.PRINTPRESS_DATA_DIR = path.join(temp, 'data')
delete process.env.PRINTPRESS_ASSET_DIR
app.setPath('userData', path.join(temp, 'profile'))
app.disableHardwareAcceleration()
app.commandLine.appendSwitch('disable-gpu')
app.commandLine.appendSwitch('in-process-gpu')
app.on('window-all-closed', () => {})
protocol.registerSchemesAsPrivileged([{ scheme:'pp', privileges:{ standard:true, secure:true, supportFetchAPI:true, corsEnabled:true } }])
const mod = name => require(path.join(root,'electron',name + '.cjs'))
const timeout = setTimeout(() => { console.error('WORKFLOW_TIMEOUT'); app.exit(1) }, 90000)
let win
const evaluate = code => win.webContents.executeJavaScript(code)
async function wait(code) {
  for (let i = 0; i < 400; i++) {
    if (await evaluate(code)) return
    await new Promise(resolve => setTimeout(resolve, 30))
  }
  throw Error(code + ' ' + await evaluate('document.body.innerText.slice(-500)'))
}
const click = label => evaluate(`(() => {
  const button = [...document.querySelectorAll('button')].find(el => el.textContent.trim() === ${JSON.stringify(label)} && el.getClientRects().length && !el.disabled)
  if (!button) throw Error('Button unavailable')
  button.focus()
  button.click()
})()`)
async function inspectDialog(name, theme) {
  await wait('!!document.querySelector("dialog.workflow[open]")')
  const info = await evaluate(`(async () => {
    document.documentElement.dataset.theme = ${JSON.stringify(theme)}
    await new Promise(resolve => setTimeout(resolve, 220))
    const panel = document.querySelector('dialog.workflow[open]')
    const box = panel.getBoundingClientRect(), body = panel.querySelector('.workflow-body')
    return {
      visible:box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth,
      overflow:body.scrollWidth > body.clientWidth + 1,
      focus:panel.contains(document.activeElement),
      title:panel.getAttribute('aria-label'),
      color:getComputedStyle(panel).backgroundColor,
    }
  })()`)
  assert.ok(info.visible && !info.overflow && info.focus, JSON.stringify(info))
  if (process.env.PRINTPRESS_UI_EVIDENCE) {
    fs.mkdirSync(process.env.PRINTPRESS_UI_EVIDENCE, { recursive:true })
    fs.writeFileSync(path.join(process.env.PRINTPRESS_UI_EVIDENCE, name + '-' + theme + '.png'), (await win.webContents.capturePage()).toPNG())
  }
  return info.color
}
async function main() {
  await app.whenReady()
  mod('media-protocol').registerMediaProtocol(session.defaultSession)
  mod('data-lock').acquireForHost()
  mod('store').saveJson('settings', { onboarded:true, demoSeeded:true })
  const keys = ['编号','姓名','场次','类别','部门','地址']
  const grid = Array.from({ length:5000 }, (_, i) => [String(i+1).padStart(6,'0'), '参会人'+i, '第'+(i%6)+'场', i%3 ? '参会代表':'特邀嘉宾','第'+(i%50)+'组','第一会议中心三层报告厅'])
  const { id } = mod('dataset').createDemoDataset([keys,...grid], '大会签到名单',new Set(keys))
  mod('templates').saveTemplate({
    name:'大会证件',datasetId:id,pageSize:{id:'custom', w:100,h:150},
    fields:keys.map((column,i) => ({ column, x:10,y:4+15*i,fontSize:15,fitMode:'shrink',boxWidth:60,minFontSize:9 })),
  })
  mod('ipc').registerIpc()
  ipcMain.handle('app:meta', () => ({ version:'1.0.0',links:{} }))
  ipcMain.handle('app:checkUpdate', () => ({ status:'current' }))
  win = new BrowserWindow({ width:1100,height:710,show:false,webPreferences:{
    preload:path.join(root,'electron','preload.cjs'), sandbox:false, contextIsolation:true, offscreen:true,backgroundThrottling:false,
  } })
  win.webContents.on('console-message', (_, level, message) => { if (level >= 2) console.error('Renderer', message) })
  await win.loadFile(path.join(root,'dist','index.html'))
  await wait('!!document.querySelector(".cell")')
  assert.ok(await evaluate('[...document.querySelectorAll(".grid-toolbar button")].every(b => b.offsetHeight < 40 && b.scrollWidth <= b.clientWidth + 1)'))
  await click('增量更新')
  await inspectDialog('merge','light')
  await click('关闭')
  await wait('document.activeElement.textContent.trim() === "增量更新"')
  await click('备份与恢复')
  const light = await inspectDialog('backup','light')
  assert.notEqual(light,await inspectDialog('backup','dark'))
  await click('关闭')
  await evaluate("document.querySelectorAll('.nav-label')[4].click()")
  await wait('!!document.querySelector(".toolbar-row-template .cs-trigger")')
  await evaluate('document.querySelector(".toolbar-row-template .cs-trigger").click()')
  await wait('!!document.querySelector(".toolbar-row-template .cs-option")')
  await evaluate(`[...document.querySelectorAll('.toolbar-row-template .cs-option')].find(el=>el.textContent.includes('大会证件')).click()`)
  await wait('!!document.querySelector(".preview-frame") && [...document.querySelectorAll("button")].some(el=>el.textContent==="出片预检"&&!el.disabled)')
  await click('出片预检')
  await wait('!!document.querySelector("dialog[open] progress")')
  await click('关闭')
  await wait('document.activeElement.textContent.trim() === "出片预检"')
  await evaluate(`(() => {
    const prototype = CanvasRenderingContext2D.prototype, original = prototype.measureText
    window.probes = 0
    prototype.measureText = function (...args) { window.probes++; return original.apply(this,args) }
  })()`)
  const start = Date.now()
  await click('出片预检')
  await wait('document.querySelector("dialog[open] .review-counts")?.textContent.includes("5000 行")')
  const firstMs = Date.now() - start
  const probes = await evaluate('window.probes')
  assert.ok(probes > 0 && probes < 15000, 'unexpected width probes ' + probes)
  await inspectDialog('review','dark')
  await evaluate(`(() => {
    const select = document.querySelector('select[aria-label="重复检查"]')
    select.value = '部门'
    select.dispatchEvent(new Event('change',{ bubbles:true }))
  })()`)
  await wait('document.querySelector("dialog[open] .review-counts")?.textContent.includes("5000 行需核对")')
  assert.equal(await evaluate('window.probes'),probes)
  assert.equal(await evaluate('document.querySelectorAll("dialog[open] article>div").length'),50)
  await inspectDialog('duplicates','light')
  await evaluate('document.querySelector("dialog[open] article").scrollTop = 400')
  await click('下一页')
  await wait('document.querySelector("dialog[open] article span").textContent.trim() === "51 行"')
  assert.equal(await evaluate('document.querySelector("dialog[open] article").scrollTop'),0)
  await click('关闭')
  console.log('WORKFLOW_OK', JSON.stringify({ firstMs,probes,extraProbes:0,rows:5000, key:'部门',focusRestored:true }))
}
main().then(() => { process.exitCode = 0 }).catch(error => { console.error(error); process.exitCode = 1 }).finally(() => {
  clearTimeout(timeout)
  if (win) win.destroy()
  mod('data-lock').release()
  app.exit(process.exitCode || 0)
})
