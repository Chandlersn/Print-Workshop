// A warning must not stall zoom, swallow intermediate dimensions, or change field geometry.
'use strict'
const { app, BrowserWindow, ipcMain } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const tmp = fs.mkdtempSync(path.join(__dirname, '.tmp-resize-'))
process.env.PRINTPRESS_DATA_DIR = path.join(tmp, 'data')
delete process.env.PRINTPRESS_ASSET_DIR
app.setPath('userData', path.join(tmp, 'userData'))
app.disableHardwareAcceleration()
app.on('window-all-closed', () => {})
const rounds = process.argv.includes('--stress') ? 200 : 10
const timeout = setTimeout(() => app.exit(1), rounds > 10 ? 180000 : 60000)
let ui
const evaluate = code => ui.webContents.executeJavaScript(code)
// 由渲染进程执行，计时包含 Vue 更新和几何读取。每十次让出事件循环，
// 让定时器、尺寸观察器和草稿持久化在连续编辑期间也能运行。
function sampler(layout, rounds) {
  const p95 = {}
  async function input(el, value, change = false) {
    el.value = value
    el.dispatchEvent(new Event('input', { bubbles:true }))
    if (change) el.dispatchEvent(new Event('change', { bubbles:true }))
    await Promise.resolve()
  }
  async function median(name, update) {
    const times = []
    for (let i = 0; i < rounds; i++) {
      if (i && i % 10 === 0) await new Promise(resolve => setTimeout(resolve, 0))
      const start = performance.now()
      await update(i)
      layout()
      times.push(performance.now() - start)
    }
    times.sort((a, b) => a - b)
    if (rounds > 10) p95[name] = times[Math.ceil(rounds * .95) - 1]
    return times[Math.floor(rounds / 2)]
  }
  return { input, median, p95 }
}
async function wait(condition) {
  for (let i = 0; i < 250; i++) {
    if (await evaluate(condition)) return
    await new Promise(resolve => setTimeout(resolve, 40))
  }
  throw Error('Timed out: ' + condition + ' ' + await evaluate('document.body.innerText.slice(0, 400)'))
}
async function run() {
  await app.whenReady()
  require('../electron/data-lock.cjs').acquireForHost()
  const designs = require('../electron/designs.cjs')
  const project = designs.saveDesign({ name:'尺寸测试', artboard:{ w:297, h:210,
    backgroundPaint:{ type:'linear', angle:30, stops:[{ offset:0, color:'#ffffff', opacity:1 }, { offset:1, color:'#112233', opacity:1 }] } },
    layers:Array.from({ length:200 }, (_, i) => ({ id:'box'+i, type:'rect', x:i%20*12, y:Math.floor(i/20)*12, w:10, h:8, fill:'#00aa00' })) })
  const { saveJson } = require('../electron/store.cjs')
  const row = { name:'测试名单', title:'第二届学术交流会议代表证', address:'第一会议中心三层报告厅' }
  const columns = Object.keys(row).map(key => ({ key, alias:key, printOn:true, filled:1 }))
  const fields = columns.map(({ key }, i) => ({
    column:key, x:10, y:10 + i * 30, fontSize:10, fitMode:'shrink', boxWidth:80, minFontSize:3,
  }))
  saveJson('settings', { onboarded:true })
  saveJson('asset-library', Array.from({ length:256 }, (_, i) => ({
    assetId:'asset_' + i.toString(16).padStart(64, '0'), displayName:'缺失图片' + i, roles:['design'],
  })))
  // 每一格都要有真实记录，避免只测到末页的单格开销。
  const records = Array.from({ length:401 }, (_, i) => ({ ...row, name:'测试名单' + (i + 1) }))
  saveJson('datasets', [{ id:'ds_resize', name:'预览', columns, rows:records, recordIds:records.map((_, i) => 'row_' + i) }])
  saveJson('templates', [{ id:'tpl_resize', name:'多联', datasetId:'ds_resize', origin:'user',
    pageSize:{ id:'custom', w:290, h:290 }, layout:{ mode:'grid', itemW:15, itemH:15 }, fields }])
  require('../electron/ipc.cjs').registerIpc()
  ipcMain.handle('app:meta', () => ({ version:'test' }))
  const compact = process.argv.includes('--compact')
  ui = new BrowserWindow({ show:false, width:compact ? 1280 : 1440, height:compact ? 800 : 1080, webPreferences:{
    preload:path.resolve(__dirname, '../electron/preload.cjs'), contextIsolation:true, sandbox:false,
    offscreen:true, backgroundThrottling:false,
  } })
  await ui.loadFile(path.resolve(__dirname, '../dist/index.html'))
  await wait("!!document.querySelector('td.cell')")
  await evaluate("document.querySelectorAll('.nav-label')[3].click()")
  await wait("!!document.querySelector('.tpl-tabs button')")
  await evaluate("document.querySelectorAll('.tpl-tabs button')[1].click()")
  await wait("!!document.querySelector('.tpl-name')")
  await evaluate("document.querySelector('.tpl-name').click()")
  await wait("document.querySelector('.field-box')?.textContent.includes('测试名单')")
  const metrics = await evaluate(`(async () => {
    const one = selector => document.querySelector(selector)
    const canvas = () => one('.canvas').getBoundingClientRect()
    const width = one('[title="纸张宽度（mm）"]'), height = one('[title="纸张高度（mm）"]')
    const item = one('[title="成品宽度（mm）"]')
    const { input, median, p95 } = (${sampler})(canvas, ${rounds})
    const plus = one('[aria-label="放大画布"]'), minus = one('[aria-label="缩小画布"]')
    const zoom = name => median(name, async i => {
      ;(i % 2 ? minus : plus).click()
      await Promise.resolve()
      if (canvas().width !== (i % 2 ? 760 : 950)) throw Error('zoom was deferred')
    })
    const zoomMs = await zoom('zoomMs')
    const controlTop = width.getBoundingClientRect().top
    await input(one('[data-testid="template-guide-position"]'), 12345)
    one('[data-testid="template-guide-add"]').click()
    await Promise.resolve()
    if (!one('.notice.error')) throw Error('warning did not appear')
    if (Math.abs(width.getBoundingClientRect().top - controlTop) > 1) throw Error('notice moved the paper controls')
    const errorZoomMs = await zoom('errorZoomMs')
    const slider = one('.canvas-zoom-slider')
    for (const control of [width, height, item, slider, plus]) {
      const r = control.getBoundingClientRect()
      if (!control.contains(document.elementFromPoint(r.x + r.width/2, r.y + r.height/2))) throw Error('blocked template control: ' + control.outerHTML)
    }
    await input(slider, 150)
    if (Math.abs(canvas().width - 1140) > 0.1) throw Error('template slider')
    await input(slider, 100)
    const pageMs = await median('pageMs', i => input(width, i % 2 ? 290 : 291, true))
    await Promise.all([input(width, 291), input(width, 290)])
    if (width.value !== '290' || Math.abs(canvas().height - 760) > 0.1) throw Error('rapid paper input lost the last value')
    const updates = []
    const firstField = one('.field-box')
    const itemMs = await median('itemMs', async i => {
      const start = performance.now()
      await input(item, i % 2 ? 15 : 16, true)
      updates.push(performance.now() - start)
    })
    if (one('.field-box') !== firstField) throw Error('field remounted')
    const itemUpdateMs = updates.sort((a,b) => a-b)[Math.floor(updates.length / 2)]
    const offset = field => field.getBoundingClientRect().left - field.closest('.canvas-cell').getBoundingClientRect().left
    const original = offset(firstField)
    const lastField = one('.canvas-cell:last-child .field-box')
    if (firstField.textContent.trim() !== '测试名单1' || lastField.textContent.trim() !== '测试名单361') throw Error('wrong grid records')
    firstField.dispatchEvent(new PointerEvent('pointerdown', { bubbles:true, button:0, clientX:120, clientY:60 }))
    await Promise.resolve()
    let previous = original
    const gridDragMs = await median('gridDragMs', async i => {
      window.dispatchEvent(new PointerEvent('pointermove', { clientX:i % 2 ? 142 : 128, clientY:60 }))
      await Promise.resolve()
      const next = offset(firstField)
      if (Math.abs(next - previous) <= 1) throw Error('grid drag stalled')
      if (Math.abs(next - offset(lastField)) > 0.1) throw Error('grid drag not mirrored')
      previous = next
    })
    window.dispatchEvent(new PointerEvent('pointerup'))
    if (offset(firstField) <= original + 1) throw Error('grid drag stalled')
    window.dispatchEvent(new KeyboardEvent('keydown', { key:'z', ctrlKey:true }))
    await Promise.resolve()
    if (Math.abs(offset(firstField) - original) > 0.1) throw Error('grid drag undo')
    one('.canvas').dispatchEvent(new PointerEvent('pointerdown', { bubbles:true, button:0 }))
    await Promise.resolve()
    width.focus()
    await input(width, '')
    const cleared = canvas().height
    await input(width, '2')
    const partial = width.value
    await input(width, '300')
    const liveWidth = canvas().height
    await input(height, '300')
    const liveHeight = canvas().height
    await input(item, '20')
    const liveCells = document.querySelectorAll('.canvas-cell').length
    const cell = one('.canvas-cell').getBoundingClientRect(), field = one('.field-box').getBoundingClientRect()
    const fontPx = parseFloat(getComputedStyle(document.querySelectorAll('.field-box')[1]).fontSize)
    if (Math.abs(cell.width - 760 * 20 / 300) > 0.1 || Math.abs(field.left - cell.left - cell.width / 10) > 0.1) throw Error('field placement')
    await input(item, 310)
    if (one('.canvas-cell')) throw Error('invalid layout')
    await input(item, 20)
    if (document.querySelectorAll('.canvas-cell').length !== liveCells || !one('.field-box')?.textContent.includes('测试名单')) throw Error('grid did not recover')
    const notice = !!one('.notice.error')
    return { zoomMs, errorZoomMs, pageMs, itemMs, itemUpdateMs, gridDragMs, p95, cleared, partial, liveWidth, liveHeight, liveCells, fontPx, notice }
  })()`)
  console.log(JSON.stringify(metrics))
  assert.ok(Math.abs(metrics.cleared - 760) < 0.1)
  assert.equal(metrics.partial, '2')
  assert.ok(Math.abs(metrics.liveWidth - 760 * 290 / 300) < 0.1)
  assert.ok(Math.abs(metrics.liveHeight - 760) < 0.1)
  assert.equal(metrics.liveCells, 300)
  const fit = require('../electron/field-fit.cjs').fitField(fields[1], row.title, 20, 15)
  assert.ok(Math.abs(metrics.fontPx - fit.size * 96 / 72) < 0.01, 'grid must use print font fit')
  assert.ok(metrics.notice)
  // 第 2 页横跨后端第 400 行的读取边界，返回时也要重新读取开头的记录。
  await evaluate("document.querySelector('[data-testid=grid-next]').click()")
  await wait("document.querySelectorAll('.canvas-cell').length===101")
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.canvas-cell .grid-field-0')].map(el=>el.textContent.trim())"),
    Array.from({length:101}, (_,i)=>'测试名单'+(301+i)))
  await evaluate("document.querySelector('[data-testid=grid-prev]').click()")
  await wait("document.querySelectorAll('.canvas-cell').length===300 && document.querySelector('.grid-field-0').textContent.trim()==='测试名单1'")
  await evaluate("document.querySelector('[data-testid=save-template]').click()")
  await wait("document.querySelector('.notice.success')?.textContent.includes('模板已保存')")
  const saved = require('../electron/templates.cjs').getTemplate('tpl_resize')
  assert.equal(saved.pageSize.w, 300)
  assert.equal(saved.pageSize.h, 300)
  assert.equal(saved.layout.itemW, 20)
  await evaluate("document.querySelectorAll('.nav-label')[2].click()")
  await wait("!!document.querySelector('.project-open')")
  await evaluate("document.querySelector('.project-open').click()")
  await wait("document.querySelectorAll('.layer-hit').length === 200 && !document.querySelector('[data-testid=design-save]').disabled")
  await evaluate("document.querySelector('[data-testid=design-toggle-assets]').click()")
  await wait("!!document.querySelector('[data-testid=asset-missing-dialog]')")
  assert.ok(await evaluate(`(() => {
    const el = document.querySelector('.board-settings input[type=number]')
    el.scrollIntoView({block:'nearest'})
    const r = el.getBoundingClientRect()
    return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el
      && document.querySelectorAll('.asset-missing-list li').length === 20
  })()`), 'missing-file notice must leave width input clickable')
  await evaluate(`(() => {
    const dt = new DataTransfer()
    dt.items.add(new File(['text'], 'notes.txt', { type:'text/plain' }))
    document.querySelector('.canvas-scroll').dispatchEvent(new DragEvent('drop', { dataTransfer:dt, bubbles:true, cancelable:true }))
  })()`)
  await wait("!!document.querySelector('.notice.error')")
  const board = await evaluate(`(async () => {
    const [w,h] = document.querySelectorAll('.board-settings input[type=number]')
    const stage = () => document.querySelector('.design-stage').getBoundingClientRect()
    const plus = document.querySelector('button[title="放大"]'), minus = document.querySelector('button[title="缩小"]')
    const { input, median, p95 } = (${sampler})(stage, ${rounds})
    const zoomMs = await median('zoomMs', i => (i % 2 ? minus : plus).click())
    const slider = document.querySelector('.board-zoom')
    for (const control of [w, h, slider, plus]) {
      const r = control.getBoundingClientRect()
      if (!control.contains(document.elementFromPoint(r.x + r.width/2, r.y + r.height/2))) throw Error('blocked design control: ' + control.outerHTML)
    }
    await input(slider, 150)
    if (Math.abs(stage().width - 1080) > 0.1) throw Error('design slider')
    await input(slider, 100)
    w.focus()
    const widthMs = await median('widthMs', i => input(w, i % 2 ? 297 : 300, true))
    const beforeBurst = stage().height
    await Promise.all([input(w, 300), input(w, 297)])
    if (w.value !== '297' || Math.abs(stage().height - beforeBurst) > 0.1) throw Error('rapid board input lost the last value')
    await input(w, '')
    const initial = stage().height
    await input(w, 31)
    await input(w, 315)
    const liveWidth = stage().height
    const notice = !!document.querySelector('.notice.error')
    w.blur()
    await Promise.resolve()
    const key = key => window.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey:true, bubbles:true }))
    key('z')
    await Promise.resolve()
    const undoWidth = w.value
    key('y')
    await Promise.resolve()
    const redoWidth = w.value
    h.focus()
    await input(h, 220.5)
    const liveHeight = stage().height
    const gradient = document.querySelector('.design-stage .design-surface-content svg')
    if (gradient.getAttribute('viewBox') !== '0 0 315 220.5') throw Error('gradient board did not resize')
    const gradientX = Number(gradient.querySelector('linearGradient').getAttribute('x2'))
    const root = document.querySelector('.design-stage .design-surface-content > div').getBoundingClientRect()
    h.blur()
    await Promise.resolve()
    await input(h, 3000, true)
    if (h.value !== '220.5' || !document.querySelector('.notice.error')) throw Error('invalid height')
    const close = document.querySelector('.notice.error .notice-close')
    close.dispatchEvent(new PointerEvent('pointerdown', { bubbles:true, cancelable:true }))
    close.click()
    await Promise.resolve()
    if (!document.querySelector('[data-testid=asset-missing-dialog]')) throw Error('closing an error closed the asset library')
    const hit = document.querySelector('[data-canvas-layer-id=box0]')
    const layer = () => document.querySelector('.design-stage [data-design-layer=box0]').getBoundingClientRect()
    const left = layer().left
    hit.dispatchEvent(new PointerEvent('pointerdown', { button:0, clientX:100, clientY:50, bubbles:true }))
    await Promise.resolve()
    const dragMs = await median('dragMs', async i => {
      const step = i % 10
      window.dispatchEvent(new PointerEvent('pointermove', { clientX:120+step, clientY:50, altKey:true }))
      await Promise.resolve()
      if (Math.abs(layer().left - left - 20-step) > 0.1) throw Error('drag not applied')
    })
    window.dispatchEvent(new PointerEvent('pointercancel'))
    await Promise.resolve()
    if (Math.abs(layer().left - left) > 0.1) throw Error('cancel drag')
    return { zoomMs, widthMs, dragMs, p95, initial, liveWidth, liveHeight, gradientX, rootHeight:root.height, undoWidth, redoWidth, notice }
  })()`)
  console.log(JSON.stringify(board))
  assert.ok(Math.abs(board.initial - 720 * 210 / 297) < 0.1)
  assert.ok(Math.abs(board.liveWidth - 480) < 0.1)
  assert.ok(Math.abs(board.liveHeight - 504) < 0.1)
  assert.ok(Math.abs(board.rootHeight - board.liveHeight) < 0.1)
  assert.equal(board.gradientX, require('../electron/design-layout.cjs').linearEndpoints(315, 220.5, 30).x2)
  assert.equal(board.undoWidth, '297')
  assert.equal(board.redoWidth, '315')
  assert.ok(board.notice)
  await evaluate("document.querySelector('[data-testid=design-save]').click()")
  await wait("document.body.innerText.includes('已保存 · v2')")
  assert.equal(designs.getDesign(project.id).artboard.h, 220.5)
}
run().then(() => finish(0), error => { console.error(error); finish(1) })
function finish(code) {
  clearTimeout(timeout)
  ui?.destroy()
  app.exit(code)
}
