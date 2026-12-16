// Exercise a real failed preview, then measure interaction through the next DOM update and layout.
'use strict'
const { app, BrowserWindow, ipcMain } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const tmp = fs.mkdtempSync(path.join(__dirname, '.tmp-interactions-'))
process.env.PRINTPRESS_DATA_DIR = path.join(tmp, 'data')
delete process.env.PRINTPRESS_ASSET_DIR
app.setPath('userData', path.join(tmp, 'userData'))
app.disableHardwareAcceleration()
app.on('window-all-closed', () => {})
const watchdog = setTimeout(() => app.exit(1), 60000)
let window
const evaluate = code => window.webContents.executeJavaScript(code)
async function wait(condition) {
  for (let i = 0; i < 250; i++) {
    if (await evaluate(condition)) return
    await new Promise(resolve => setTimeout(resolve, 30))
  }
  throw Error('Timed out: ' + condition + ' ' + await evaluate('document.body.innerText.slice(0, 500)'))
}

async function main() {
  await app.whenReady()
  require('../electron/data-lock.cjs').acquireForHost()
  const { saveJson } = require('../electron/store.cjs')
  const rows = Array.from({ length:10000 }, (_, i) => ({ name:'参会人' + i, photo:'无效?' + i }))
  const columns = ['name', 'photo'].map(key => ({ key, alias:key, printOn:true }))
  saveJson('settings', { onboarded:true })
  saveJson('datasets', [{ id:'ds_bench', name:'基准名单', rows, columns, photoMatchColumn:'photo', recordIds:rows.map((_, i) => 'row_' + i) }])
  const design = require('../electron/designs.cjs').saveDesign({
    name:'测试底图', artboard:{ w:90, h:60 },
    layers:[{ id:'portrait', type:'image', variable:true, bindColumn:'photo', x:10, y:10, w:30, h:40, fit:'contain' }],
  })
  require('../electron/templates.cjs').saveTemplate({
    name:'测试模板', datasetId:'ds_bench', pageSize:{ id:'custom', w:90, h:60 },
    fields:[{ column:'name', x:55, y:30, fontSize:16 }], backgroundDesign:{ id:design.id, revision:design.revision },
  })
  require('../electron/ipc.cjs').registerIpc()
  // 在隔离的数据目录注入一次真实 IPC 拒绝，下一次走正常写入，验证错误后的编辑恢复。
  let rejectEdit = true
  ipcMain.removeHandler('dataset:updateCell')
  ipcMain.handle('dataset:updateCell', (_event, { datasetId, rowIndex, key, value }) => {
    if (rejectEdit) {
      rejectEdit = false
      throw Error('单元格暂时无法保存。' + '请检查名单并重新尝试。'.repeat(12))
    }
    return require('../electron/dataset.cjs').updateCell(datasetId, rowIndex, key, value)
  })
  ipcMain.removeHandler('photo:importDialog')
  ipcMain.handle('photo:importDialog', () => { throw Error('照片文件夹无法读取，请重新选择。') })
  ipcMain.removeHandler('job:list')
  ipcMain.handle('job:list', () => { throw Error('打印历史暂时不可用') })
  ipcMain.handle('app:meta', () => ({ version:'test', links:{} }))
  window = new BrowserWindow({ show:false, width:1400, height:900, webPreferences:{
    preload:path.resolve(__dirname, '../electron/preload.cjs'), contextIsolation:true, sandbox:false,
    offscreen:true, backgroundThrottling:false,
  } })
  await window.loadFile(path.resolve(__dirname, '../dist/index.html'))
  await wait("!!document.querySelector('td.cell')")
  const tableTop = await evaluate(`document.querySelector('.table-scroll').getBoundingClientRect().top`)
  await evaluate(`document.querySelector('td.cell').click()`)
  await wait("!!document.querySelector('.cell-input')")
  await evaluate(`(() => {
    const input = document.querySelector('.cell-input')
    input.focus()
    input.value = '未丢失的编辑'
    input.dispatchEvent(new Event('input', { bubbles:true }))
    input.dispatchEvent(new KeyboardEvent('keyup', { key:'Enter', bubbles:true }))
  })()`)
  await wait("!!document.querySelector('.dataset-feedback.error') && !!document.querySelector('.cell-input')")
  const recovered = await evaluate(`(async () => {
    const notice = document.querySelector('.dataset-feedback')
    const input = document.querySelector('.cell-input')
    const toggle = notice.querySelector('[aria-expanded]')
    if (!toggle || getComputedStyle(notice.querySelector('.notice-text')).pointerEvents !== 'none') throw Error('notice intercepts clicks')
    toggle.click()
    await Promise.resolve()
    if (toggle.getAttribute('aria-expanded') !== 'true') throw Error('long error hidden')
    const top = document.querySelector('.table-scroll').getBoundingClientRect().top
    notice.querySelector('.notice-close').click()
    await Promise.resolve()
    return { top, value:input.value, focused:document.activeElement === input }
  })()`)
  assert.deepEqual(recovered, { top:tableTop, value:'未丢失的编辑', focused:true })
  await evaluate(`document.querySelector('.cell-input').dispatchEvent(new KeyboardEvent('keyup', { key:'Enter', bubbles:true }))`)
  await wait("!document.querySelector('.cell-input') && document.querySelector('td.cell').textContent.includes('未丢失的编辑')")
  assert.equal(require('../electron/dataset.cjs').getDataset('ds_bench').rows[0].name, '未丢失的编辑')
  await evaluate("document.querySelectorAll('.nav-label')[1].click()")
  await wait("!!document.querySelector('.photo-search') && !document.querySelector('.photo-processing p[role=status]')")
  const photoTop = await evaluate(`(() => {
    const search = window.__search = document.querySelector('.photo-search')
    const top = search.getBoundingClientRect().top
    document.querySelector('.photo-actions .btn-primary').click()
    return top
  })()`)
  await wait("!!document.querySelector('#photo-feedback .photo-error')")
  assert.ok(await evaluate(`document.querySelector('.photo-search') === window.__search`), '照片导入失败保留原来的搜索框和结果列表')
  assert.equal(await evaluate(`window.__search.getBoundingClientRect().top`), photoTop)
  await evaluate("document.querySelectorAll('.nav-label')[4].click()")
  await wait("document.querySelector('.toast')?.textContent.includes('打印历史读取失败') && !!document.querySelector('.toolbar-row-template .cs-trigger')")
  assert.equal(await evaluate("!!document.querySelector('[data-testid=print-preview-demo]')"), false, '普通名单不作为示例')
  await evaluate("document.querySelector('.toast .notice-close').click()")
  await wait("!document.querySelector('.toast')")
  await evaluate("document.querySelector('.toolbar-row-template .cs-trigger').click()")
  await wait("!!document.querySelector('.toolbar-row-template .cs-option')")
  const start = performance.now()
  await evaluate("document.querySelector('.toolbar-row-template .cs-option').click()")
  await wait("document.querySelector('.toast')?.textContent.includes('预览失败') && document.querySelector('.photo-count.blocking') && document.querySelector('.range-bar')?.textContent.includes('10000 行')")
  const readyMs = performance.now() - start
  const metrics = await evaluate(`(async () => {
    const one = selector => document.querySelector(selector)
    const measure = async button => {
      const start = performance.now()
      button.click()
      await Promise.resolve()
      document.body.getBoundingClientRect()
      return performance.now() - start
    }
    const options = document.querySelectorAll('[data-testid="print-record-design-row"] option').length
    if (getComputedStyle(one('.toast .notice-text')).pointerEvents !== 'none') throw Error('preview error blocks controls')
    const dismissMs = await measure(one('.toast .notice-close'))
    const openMs = await measure([...document.querySelectorAll('.photo-count')].find(el => el.textContent.includes('名称无效')))
    const rendered = document.querySelectorAll('.photo-issue-row').length
    async function jumpLast(pageSize) {
      const jump = one('.list-pager input')
      jump.value = Math.ceil(10000 / pageSize)
      jump.dispatchEvent(new Event('change', { bubbles:true }))
      await Promise.resolve()
    }
    await jumpLast(rendered)
    if (!one('.photo-issue-row:last-child button').textContent.includes('10000')) throw Error('last issue not accessible')
    const closeMs = await measure(one('.photo-issues-head button'))
    const scopeMs = await measure([...document.querySelectorAll('.range-bar button')].find(el => el.textContent === '选择打印行'))
    const toggles = []
    for (let i = 0; i < 11; i++) toggles.push(await measure(one('.scope-row input')))
    await jumpLast(document.querySelectorAll('.scope-row').length)
    if (!one('.scope-row:last-child').textContent.includes('10000')) throw Error('last record not accessible')
    await measure(one('.scope-row:last-child input'))
    const jump = one('.list-pager input')
    jump.value = 1
    jump.dispatchEvent(new Event('change', { bubbles:true }))
    await Promise.resolve()
    if (!one('.scope-count').textContent.includes('9998')) throw Error('lost selection across pages')
    return { options, dismissMs, openMs, rendered, closeMs, scopeMs, toggleMedianMs:toggles.sort((a,b)=>a-b)[5] }
  })()`)
  console.log(JSON.stringify({ rows:rows.length, readyMs, ...metrics }))
  assert.equal(metrics.options, 0)
  assert.ok(metrics.rendered > 0 && metrics.rendered <= 50)
  assert.equal(await evaluate("document.querySelector('.scope-row input').checked"), false)
}
main().then(() => finish(0), error => { console.error(error); finish(1) })
function finish(code) {
  clearTimeout(watchdog)
  window?.destroy()
  app.exit(code)
}
