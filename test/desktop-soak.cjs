'use strict'
// npm run test:soak -- --seconds=120   或   npm run test:soak -- --hours=8
// 默认运行 2 分钟。测试计时从导入和首屏加载完成后开始，不会提交打印任务。
const { run, open, root, tmp, evaluate, click, tab, textButton, wait, delay } = require('./helpers/desktop-session.cjs')
const { nativeImage, app } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { performance } = require('node:perf_hooks')
const { saveJson } = require('../electron/store.cjs')
const photos = require('../electron/photo-library.cjs')
const { makeThumbnail } = require('../electron/asset-thumbnails.cjs')
const designs = require('../electron/designs.cjs')

const rows = 10000, count = 500, width = 1920, height = 1080
const arg = process.argv.find(a => a.startsWith('--seconds=') || a.startsWith('--hours='))
const seconds = arg ? Number(arg.split('=')[1]) * (arg.startsWith('--hours=') ? 3600 : 1) : 120
assert.ok(Number.isInteger(seconds) && seconds > 0 && seconds <= 86400, '测试时长须在 1 秒到 24 小时之间')
const dir = path.join(root, '.workbuddy-ai', 'tmp', 'desktop-soak')
fs.mkdirSync(dir, { recursive:true })
const file = path.join(dir, Date.now() + '.json')
const restMs = seconds >= 3600 ? 30000 : 0
const historyCount = process.argv.includes('--history') ? 80 : 0
const report = { version:require('../package.json').version, pid:process.pid, historyCount,
  rows, photos:count, width, height, seconds, restMs, cycles:0, status:'preparing', samples:[] }
function record() {
  report.updatedAt = new Date().toISOString()
  require('../electron/atomic-write.cjs').writeFileAtomic(file, JSON.stringify(report, null, 2))
}
process.once('exit', () => {
  if (['preparing','running'].includes(report.status)) {
    report.status = 'interrupted'
    record()
  }
})

async function prepare() {
  const datasetId = 'ds_soak', folder = path.join(tmp, 'source')
  const records = Array.from({ length:rows }, (_, i) => ({ name:'参会人-' + (i + 1), photo:i < count ? 'p' + i : '' }))
  const columns = ['name', 'photo'].map(key => ({ key, alias:key, type:'text', printOn:true }))
  saveJson('datasets', [{ id:datasetId, name:'连续运行名单', photoMatchColumn:'photo', rows:records, columns,
    recordIds:records.map((_, i) => 'p_' + i) }])
  fs.mkdirSync(folder)
  // 同一块 BGRA 缓冲区逐张修改，生成内容、哈希各不相同的高清 JPEG。
  const pixels = Buffer.alloc(width * height * 4, 255)
  for (let i = 0; i < width * height; i++) {
    pixels[4 * i] = i % width >> 3
    pixels[4 * i + 1] = Math.floor(i / width) >> 3
  }
  for (let i = 0; i < count; i++) {
    pixels.fill(Buffer.from([0, 80, 160, 255]), i * 8 * width, (i + 1) * 8 * width)
    const jpeg = nativeImage.createFromBitmap(pixels, { width, height }).toJPEG(92)
    fs.writeFileSync(path.join(folder, 'p' + i + '.jpg'), jpeg)
    if (i % 10 === 0) await delay(1)
  }
  const start = performance.now()
  const result = await photos.importFolder({ datasetId, column:'photo', folder }, { makeThumbnail })
  report.importMs = Math.round(performance.now() - start)
  assert.equal(result.counts.matched, count)
  assert.equal(new Set(result.files.map(f => f.assetId)).size, count)
  assert.ok(result.files.every(f => f.width === width && f.height === height && f.thumbFile))
  const card = designs.saveDesign({ name:'照片模板', artboard:{ w:90, h:60 }, layers:[
    { id:'portrait', type:'image', variable:true, bindColumn:'photo', x:2, y:2, w:30, h:40, fit:'contain' },
  ] })
  const tpl = require('../electron/templates.cjs').saveTemplate({ name:'参会证', datasetId, pageSize:{ id:'custom', w:90, h:60 },
    fields:[{ column:'name', x:55, y:30, fontSize:12 }], backgroundDesign:{ id:card.id, revision:card.revision } })
  designs.saveDesign({ name:'复杂工程', artboard:{ w:297, h:210 },
    layers:Array.from({ length:200 }, (_, i) => ({ id:'rect' + i, type:'rect', x:i%20*12, y:Math.floor(i/20)*12, w:10, h:8, fill:'#117755' })) })
  if (historyCount) {
    const selection = Array.from({length:3000}, (_,i) => i * 2)
    const selectionIds = selection.map(i => 'p_' + i)
    saveJson('print-jobs', Array.from({length:historyCount}, (_,i) => ({
      id:'job_soak_' + i, datasetId, templateId:tpl.id, templateName:tpl.name, datasetName:'连续运行名单',
      recordCount:selection.length, totalRows:rows, mode:'pdf', status:'ok', partial:true,
      selection, selectionIds, createdAt:new Date().toISOString(),
    })))
  }
  console.log('imported', count, 'distinct images with thumbnails in', report.importMs, 'ms')
}

async function cycle() {
  const t = performance.now()
  await tab('打印中心')
  await wait("document.querySelector('.preview-frame')?.contentDocument?.querySelector('img[data-photo-layer-id]')?.naturalWidth > 0", 45000)
  const firstPageMs = Math.round(performance.now() - t)
  await wait("document.querySelector('.range-count')?.textContent.includes('10000 人') && document.querySelector('[data-testid=print-output-dpi]')?.textContent.includes('500 张')", 45000)
  const previewMs = Math.round(performance.now() - t)
  let historyMs
  if (historyCount) {
    const startHistory = performance.now()
    await click('.history-trigger')
    await wait("document.querySelectorAll('.history-modal tbody tr').length === 50")
    await textButton('.history-modal .list-pager button', '下一页')
    await wait("document.querySelectorAll('.history-modal tbody tr').length === 30")
    await textButton('.history-head button', '关闭')
    await wait("!document.querySelector('.history-modal')")
    historyMs = Math.round(performance.now() - startHistory)
  }
  await tab('数据')
  await wait("!!document.querySelector('td.cell')")
  const start = performance.now()
  await tab('变量照片')
  await wait("document.querySelector('.photo-match-summary')?.textContent.includes('500 / 10000')", 45000)
  const photoMs = Math.round(performance.now() - start)
  await tab('模板')
  await wait("!!document.querySelector('.tpl-tabs')")
  if (!report.cycles) {
    await textButton('.tpl-tabs button', '常用')
    await wait("!!document.querySelector('.tpl-name')")
    await click('.tpl-name')
  }
  await wait("!!document.querySelector('.field-box')")
  await evaluate(`(() => {
    const el = document.querySelector('[data-testid=template-guide-position]')
    el.value = 12345
    el.dispatchEvent(new Event('input', { bubbles:true }))
    document.querySelector('[data-testid=template-guide-add]').click()
  })()`)
  await wait("!!document.querySelector('.notice.error')")
  const zoomMs = await zoom('.canvas-zoom-slider', '.canvas')
  await tab('底图制作')
  if (!report.cycles) {
    await wait("[...document.querySelectorAll('.project-open b')].some(e => e.textContent === '复杂工程')")
    await textButton('.project-open b', '复杂工程')
  }
  await wait("document.querySelectorAll('.layer-hit').length === 200")
  const boardMs = await zoom('.board-zoom', '.design-stage')
  await tab('数据')
  await wait("!!document.querySelector('td.cell')")
  return { firstPageMs, previewMs, historyMs, photoMs, zoomMs, boardMs, cycleMs:Math.round(performance.now() - t) }
}

function zoom(slider, target) {
  return evaluate(`(async () => {
    const el = document.querySelector('${slider}')
    const read = () => document.querySelector('${target}').getBoundingClientRect().width
    const before = read(), start = performance.now(), original = Number(el.value)
    for (const value of [original + 10, original]) {
      el.value = value
      el.dispatchEvent(new Event('input', { bubbles:true }))
      await Promise.resolve()
      if (value === original ? Math.abs(read() - before) > .1 : read() <= before) throw Error('画布未同步缩放')
    }
    return Math.round((performance.now() - start) * 5) / 10
  })()`)
}

async function main() {
  console.log('report', file)
  record()
  await prepare()
  const win = await open(1440)
  const devtools = win.webContents.debugger
  devtools.attach('1.3')
  await devtools.sendCommand('Performance.enable')
  const start = performance.now()
  report.startedAt = new Date().toISOString()
  let lastSample = -Infinity
  report.status = 'running'
  do {
    const timing = await cycle()
    report.cycles++
    const elapsed = performance.now() - start
    report.elapsedSeconds = Math.round(elapsed / 100) / 10
    if (report.elapsedSeconds - lastSample >= Math.max(5, seconds / 240) || elapsed >= seconds * 1000) {
      const { metrics } = await devtools.sendCommand('Performance.getMetrics')
      const { JSHeapUsedSize, Documents, Nodes, JSEventListeners } = Object.fromEntries(metrics.map(m => [m.name, m.value]))
      const pid = win.webContents.getOSProcessId()
      const renderer = app.getAppMetrics().find(p => p.pid === pid)
      const sample = { cycle:report.cycles, elapsedSeconds:report.elapsedSeconds, ...timing,
        heapMB:Math.round(JSHeapUsedSize / 1048576), rendererMB:Math.round(renderer.memory.workingSetSize / 1024),
        mainMB:Math.round(process.memoryUsage().rss / 1048576), Documents, Nodes, JSEventListeners }
      report.samples.push(sample)
      lastSample = report.elapsedSeconds
      record()
      console.log(JSON.stringify(sample))
    }
    if (elapsed >= seconds * 1000) break
    if (restMs) await delay(Math.min(restMs, seconds * 1000 - elapsed))
  } while (true)
  devtools.detach()
  assert.equal(require('../electron/print.cjs').listJobs().length, historyCount)
  report.status = 'completed'
  report.finishedAt = new Date().toISOString()
  record()
  console.log('SOAK_OK', report.cycles, report.elapsedSeconds, file)
}
run(async () => {
  try { await main() }
  catch (err) { report.status = 'failed'; report.error = err.message; record(); throw err }
}, seconds * 1000 + 300000)
