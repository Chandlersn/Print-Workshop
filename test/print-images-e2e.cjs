/** Real Electron raster and UI regression checks for per-record PNG exports. */
const { app, BrowserWindow, nativeImage, ipcMain, protocol } = require('electron')
const fs = require('fs')
const path = require('path')
const assert = require('assert/strict')
const { pathToFileURL } = require('url')
const ROOT = path.resolve(__dirname, '..')
const CODE = path.resolve(process.env.PRINTPRESS_REVIEW_CODE || ROOT)
const displayScale = Number(process.env.PRINTPRESS_REVIEW_SCALE || 1.25)
const runName = process.env.PRINTPRESS_REVIEW_RUN || `source-${displayScale}-${Date.now()}`
const output = path.join(ROOT, '.workbuddy-ai/tmp/print-images-review', runName)
const temp = fs.mkdtempSync(path.join(__dirname, '.tmp-print-images-e2e-'))
const data = path.join(temp, 'data')
fs.mkdirSync(output, { recursive: true })
if (process.env.PRINTPRESS_REVIEW_SOURCE_DATA) fs.cpSync(process.env.PRINTPRESS_REVIEW_SOURCE_DATA, data, { recursive: true })
else fs.mkdirSync(data, { recursive: true })
process.env.PRINTPRESS_DATA_DIR = data
app.setPath('userData', path.join(temp, 'userData'))
app.disableHardwareAcceleration()
app.commandLine.appendSwitch('disable-gpu')
app.commandLine.appendSwitch('in-process-gpu')
app.commandLine.appendSwitch('force-device-scale-factor', String(displayScale))
protocol.registerSchemesAsPrivileged([{ scheme: 'pp', privileges: { standard: true, secure: true, supportFetchAPI: true } }])
app.on('window-all-closed', () => {})
const evidence = { displayScale, code: CODE, checks: [], images: [] }
evidence.captures = []
app.on('browser-window-created', (_event, win) => {
  const debug = win.webContents.debugger
  const send = debug.sendCommand.bind(debug)
  debug.sendCommand = async (method, params, ...rest) => {
    const result = await send(method, params, ...rest)
    if (method === 'Page.captureScreenshot' && params.format === 'png') {
      const buffer = Buffer.from(result.data, 'base64')
      const capture = { clip: params.clip, width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
      evidence.captures.push(capture)
      console.log('RAW_CAPTURE', JSON.stringify(capture))
    }
    return result
  }
})
function check(value, label) { assert.ok(value, label); evidence.checks.push(label); console.log('PASS', label) }
const watchdog = setTimeout(() => { console.error('PRINT_IMAGES_TIMEOUT'); app.exit(1) }, 180000)
const mod = name => require(path.join(CODE, 'electron', name + '.cjs'))
function pixel(image, x, y) {
  const { width } = image.getSize()
  const i = (y * width + x) * 4
  return [...image.toBitmap().subarray(i, i + 4)]
}
function inspect(file, w, h, corners = true) {
  const bytes = fs.readFileSync(file)
  const image = nativeImage.createFromBuffer(bytes)
  const size = mod('images').imageSizeFromBuffer(bytes)
  check(size.width === w && size.height === h, `${path.basename(file)} actual PNG ${w}x${h}`)
  if (corners) {
    const colors = [[0, 0, 255], [0, 128, 0], [255, 0, 0], [0, 255, 255]]
    for (const [index, [x, y]] of [[.05, .05], [.95, .05], [.05, .95], [.95, .95]].entries()) {
      const p = pixel(image, Math.floor(size.width * x), Math.floor(size.height * y))
      check(colors[index].every((v, c) => Math.abs(p[c] - v) < 8) && p[3] === 255,
        `${path.basename(file)} corner ${index + 1} has artwork, no external canvas (${p})`)
    }
  }
  evidence.images.push({ file, ...size, bytes: bytes.length })
  return image
}
async function main() {
  await app.whenReady()
  mod('media-protocol').registerMediaProtocol(require('electron').session.defaultSession)
  const printer = mod('printer')
  const render = mod('render-engine')
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><path fill="red" d="M0 0h200v200H0z"/><path fill="green" d="M200 0h200v200H200z"/><path fill="blue" d="M0 200h200v200H0z"/><path fill="yellow" d="M200 200h200v200H200z"/></svg>'
  const url = 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64')
  const template = { name: 'Raster acceptance', pageSize: { id: 'a4-portrait', w: 210, h: 297 }, fields: [] }
  function html(tpl, selector = '.page') {
    return render.buildHtml(tpl, [{}], { withToolbar: false,
      preparedDesign: { css: `${selector}{background-image:url('${url}');background-size:100% 100%}`, html: '', fontFamilies: [] } })
  }
  for (const dpi of [150, 300, 600]) {
    const file = path.join(output, `a4-${dpi}.png`)
    await printer.exportPng(html(template), file, { widthMm: 210, heightMm: 297, dpi })
    inspect(file, Math.ceil(210 / 25.4 * dpi), Math.ceil(297 / 25.4 * dpi))
  }
  const grid = { ...template, layout: { mode: 'grid', itemW: 85, itemH: 54, showCutMarks: true } }
  const file = path.join(output, 'grid-cell-300.png')
  await printer.exportPng(html(grid, '.cell'), file, { widthMm: 210, heightMm: 297, dpi: 300, cropToCell: true })
  inspect(file, Math.ceil(85 / 25.4 * 300), Math.ceil(54 / 25.4 * 300))
  for (const [format, ext] of [['jpeg', 'jpg'], ['webp', 'webp']]) {
    const target = path.join(output, `grid-cell-300.${ext}`)
    await printer.exportPng(html(grid, '.cell'), target, { widthMm: 210, heightMm: 297, dpi: 300, cropToCell: true, format, quality: 85 })
    const bytes = fs.readFileSync(target), size = mod('images').imageSizeFromBuffer(bytes)
    check(size?.width === Math.ceil(85 / 25.4 * 300) && size?.height === Math.ceil(54 / 25.4 * 300), `${format} grid exports the cell at exact requested dimensions`)
  }

  const dataset = mod('dataset'), templates = mod('templates'), api = mod('api'), print = mod('print')
  const csv = path.join(temp, 'review.csv')
  fs.writeFileSync(csv, '编号,姓名\n' + Array.from({ length: 20 }, (_, i) => `${i + 1},Review${i + 1}`).join('\n'), 'utf8')
  const ds = dataset.getDataset(dataset.importFromFile(csv).id)
  dataset.setColumnPrint(ds.id, '姓名', true)
  const bg = nativeImage.createFromBuffer(Buffer.from(await (async () => {
    const win = await printer.loadHtml(`<html><body style="margin:0"><img width="400" height="400" src="${url}"></body></html>`, { capture: true })
    try { return (await win.webContents.capturePage({ x: 0, y: 0, width: 400, height: 400 })).toPNG() } finally { win.destroy() }
  })()))
  fs.mkdirSync(path.join(data, 'print-bg'), { recursive: true })
  fs.writeFileSync(path.join(data, 'print-bg/review.png'), bg.toPNG())
  const session = printer.createImageSession()
  try {
    const withPhoto = render.prepareHtmlRenderer(template, { withToolbar: false, preparedDesign: {
      css: '', fontFamilies: [], renderInstance: row => row.photo ? '<img src="pp://media/print-bg/review.png">' : '',
    } })
    for (const photo of [false, true, false]) {
      const page = withPhoto([{ photo }])
      await session.load(page.html, page)
      await session.win.webContents.executeJavaScript(`(${printer.waitPrintResources.toString()})(5000)`)
      const width = await session.win.webContents.executeJavaScript('document.images[0]?.naturalWidth || 0')
      check(photo ? width > 0 : width === 0, 'mixed batch loads or clears the current record photo')
    }
  } finally { session.close() }
  const tpl = templates.saveTemplate({ name: 'PNG 20 rows review', datasetId: ds.id, pageSize: template.pageSize,
    background: 'print-bg/review.png', fields: [{ column: '姓名', label: '姓名', x: 30, y: 45, fontSize: 14 }] })
  const qrTemplate = templates.saveTemplate({ name: '条件二维码', datasetId: ds.id, pageSize: { id: 'custom', w: 80, h: 60 },
    fields: [{ column: '姓名', kind: 'qr', qrSize: 30, qrPrefix: '签到-000', x: 25, y: 25,
      when: { column: '编号', op: 'eq', value: '2' } }] })
  const qrFile = path.join(output, 'variable-qr.png')
  const qrHtml = print.buildBatchHtml(ds.id, qrTemplate.id, [1]).html
  await printer.exportPng(qrHtml, qrFile, { widthMm: 80, heightMm: 60, dpi: 300 })
  const qrImage = nativeImage.createFromPath(qrFile)
  const qrSize = qrImage.getSize()
  const decoded = require('jsqr')(new Uint8ClampedArray(qrImage.toBitmap()), qrSize.width, qrSize.height)
  check(decoded?.data === '签到-000Review2' && !print.buildBatchHtml(ds.id, qrTemplate.id, [0]).html.includes('data-qr='),
    '300dpi 实际 PNG 可扫码还原中文前缀、前导零和行值，条件不匹配时隐藏')
  async function apiExport(t, d, name, rows, dpi = 150, fields) {
    const directory = path.join(output, name)
    const progress = []
    const result = await api.call('print:exportImages', {
      datasetId: d.id, templateId: t.id, rows, outputDpi: dpi,
      field1: fields?.[0] || '编号', field2: fields?.[1] || '姓名',
    }, { allowWrite: true, printer, dialog: { openDirectory: async () => ({ canceled: false, filePaths: [directory] }) },
      emit: (channel, event) => { if (channel === 'print:progress') progress.push(event.index) } })
    check(result.count === (rows?.length || d.rows.length), `${name} full API record count correct`)
    check(fs.readdirSync(directory).length === result.count && progress.length === result.count, `${name} file count equals progress and success count`)
    return result
  }
  const started = performance.now()
  const all = await apiExport(tpl, ds, 'all-20', null)
  console.log('A4 PNG 150 dpi, 20 records (ms):', Math.round(performance.now() - started))
  check(all.files.some(f => path.basename(f) === '20_Review20.png'), 'filename combines selected values and all-row indexing reaches row 20')
  const allJob = print.listJobs().find(job => job.id === all.jobId)
  check(allJob?.mode === 'images' && allJob.status === 'ok' && allJob.recordCount === 20 && allJob.completedCount === 20, 'full PNG export creates successful history with 20 completed records')
  check(allJob.imageNameFields.join(',') === '编号,姓名' && allJob.outputDpi === 150 && fs.existsSync(print.resolveSnapshot(all.jobId)), 'PNG history preserves naming fields, DPI and archived snapshot')
  check(fs.readFileSync(print.resolveSnapshot(all.jobId), 'utf8').includes('Review20'), 'PNG history snapshot includes the entire exported scope')
  const marked = dataset.listDatasets().find(d => d.id === ds.id)
  check(marked.printCount === 1 && marked.lastPrintMode === 'images' && marked.lastPrintedAt, 'successful full PNG export automatically marks the dataset printed')
  const selected = await apiExport(tpl, ds, 'selected', [1, 3])
  check(!fs.readFileSync(all.files[0]).equals(fs.readFileSync(all.files[1])), 'successive records render different artwork')
  check(fs.readFileSync(selected.files[0]).equals(fs.readFileSync(all.files[1])), 'the same record in a second batch renders identically')
  check(selected.files.map(f => path.basename(f)).join(',') === '2_Review2.png,4_Review4.png', 'selected records keep original dataset indexes')
  const partialJob = print.listJobs().find(job => job.id === selected.jobId)
  check(partialJob.partial && partialJob.selection.join(',') === '1,3' && partialJob.selectionIds.length === 2, 'partial PNG export archives stable selected record identities')
  check(dataset.listDatasets().find(d => d.id === ds.id).printCount === 1, 'partial PNG export does not mark the entire dataset printed')
  inspect(all.files[0], Math.ceil(210 / 25.4 * 150), Math.ceil(297 / 25.4 * 150), false)
  const firstBytes = fs.readFileSync(all.files[0])
  const phys = firstBytes.indexOf(Buffer.from('pHYs'))
  check(phys > 0 && firstBytes.readUInt32BE(phys + 4) === Math.round(150 / 0.0254), 'PNG records chosen physical DPI in pHYs')
  const collision = await api.call('print:exportImages', { datasetId: ds.id, templateId: tpl.id, rows: [0], field1: '编号', field2: '姓名', outputDpi: 150 },
    { allowWrite: true, printer, dialog: { openDirectory: async () => ({ filePaths: [path.dirname(all.files[0])] }) } })
  check(path.basename(collision.files[0]) === '1_Review1 (2).png' && fs.readFileSync(all.files[0]).equals(firstBytes), 'existing files get duplicate suffix and original bytes stay unchanged')
  let falseSuccess = false, falseProgress = 0
  try {
    await api.call('print:exportImages', { datasetId: ds.id, templateId: tpl.id, rows: [0], field1: '编号', field2: '姓名', outputDpi: 150 }, {
      allowWrite: true, printer: { exportPng: async (_html, target) => ({ path: target }) },
      dialog: { openDirectory: async () => ({ filePaths: [path.join(output, 'unwritten')] }) }, emit: () => falseProgress++,
    })
    falseSuccess = true
  } catch (error) { check(error.message.includes('未成功写入磁盘'), 'missing written file causes an explicit export failure') }
  check(!falseSuccess && falseProgress === 0, 'no success result or progress emitted before file exists')
  check(print.listJobs()[0].mode === 'images' && print.listJobs()[0].status === 'failed' && print.listJobs()[0].completedCount === 0,
    'PNG export failure is recorded in history with zero completed files')
  check(dataset.listDatasets().find(d => d.id === ds.id).printCount === 1, 'failed PNG export does not change dataset print status')
  let attempts = 0
  try {
    await api.call('print:exportImages', { datasetId: ds.id, templateId: tpl.id, rows: null, field1: '编号', field2: '姓名', outputDpi: 150 }, {
      allowWrite: true, printer: { ...printer, exportPng: async (...args) => {
        if (++attempts === 2) throw new Error('验收：第二张渲染失败')
        return printer.exportPng(...args)
      } }, dialog: { openDirectory: async () => ({ filePaths: [path.join(output, 'mid-failure')] }) },
    })
    assert.fail('a mid-export error must propagate')
  } catch (error) { check(error.message.includes('第二张渲染失败'), 'mid-export rendering failure propagates') }
  const interrupted = print.listJobs()[0]
  check(interrupted.status === 'failed' && interrupted.completedCount === 1 && interrupted.recordCount === 20,
    'failed full export records one saved image out of twenty')
  check(dataset.listDatasets().find(d => d.id === ds.id).printCount === 1, 'partially saved full export does not mark dataset printed')
  const changedDir = path.join(output, 'changed-input')
  await assert.rejects(api.call('print:exportImages', { datasetId: ds.id, templateId: tpl.id, rows: [0, 1],
    field1: '编号', field2: '姓名', outputDpi: 150, outputDir: changedDir }, { allowWrite: true, printer,
    emit: () => dataset.updateCell(ds.id, 1, '姓名', 'Changed') }), /出片期间名单/)
  check(fs.readdirSync(changedDir).length === 1 && print.listJobs()[0].completedCount === 1,
    'changed input stops the batch before writing another record')
  dataset.updateCell(ds.id, 1, '姓名', 'Review2')
  const beforeCancel = print.listJobs().length
  const canceled = await api.call('print:exportImages', { datasetId: ds.id, templateId: tpl.id, field1: '编号', field2: '姓名' },
    { allowWrite: true, printer, dialog: { openDirectory: async () => ({ canceled: true }) } })
  check(canceled.canceled && print.listJobs().length === beforeCancel && dataset.listDatasets().find(d => d.id === ds.id).printCount === 1,
    'canceling the folder chooser adds no print record or dataset mark')

  const real = JSON.parse(fs.readFileSync(path.join(data, 'templates.json'), 'utf8')).find(t => t.backgroundDesign && t.id !== tpl.id)
  if (process.env.PRINTPRESS_REVIEW_SOURCE_DATA && real) {
    const realDs = dataset.getDataset(real.datasetId)
    const fields = realDs.columns.slice(0, 2).map(c => c.key)
    const previousCount = dataset.listDatasets().find(d => d.id === realDs.id).printCount || 0
    const result = await apiExport(real, realDs, 'real-certificate', null, 300, fields)
    const spec = render.pageSpec(real.pageSize)
    for (const image of result.files) inspect(image, Math.ceil(spec.w / 25.4 * 300), Math.ceil(spec.h / 25.4 * 300), false)
    check(dataset.listDatasets().find(d => d.id === realDs.id).printCount === previousCount + 1 && print.listJobs()[0].id === result.jobId,
      'real certificate export records the full job and marks the isolated dataset')
    evidence.realTemplate = { name: real.name, count: result.count }
  }

  mod('store').saveJson('settings', { onboarded: true })
  const legacy = { ...templates.getTemplate(tpl.id), id: 'legacy-unbound', name: '旧版未绑定模板', datasetId: '', overprint: true }
  mod('store').saveJson('templates', [...mod('store').loadJson('templates'), legacy])
  print.createJob({ datasetId: ds.id, datasetName: ds.name, templateId: legacy.id, templateName: legacy.name,
    mode: 'pdf', status: 'ok', recordCount: 1, totalRows: 20, partial: true, selection: [0], selectionIds: [ds.recordIds[0]] })
  print.createJob({ datasetId: ds.id, datasetName: ds.name, templateId: tpl.id, templateName: tpl.name,
    mode: 'pdf', status: 'ok', recordCount: 20, historyRows: print.buildBatchHtml(ds.id, tpl.id, null, { forBatches: true }).historyRows,
    snapshotHtml: '<html>review</html>' })
  mod('ipc').registerIpc()
  // 只记录试打请求，绝不打开系统打印对话框或发送纸张。
  const trialRequests = []
  ipcMain.removeHandler('print:send')
  ipcMain.handle('print:send', (_event, payload) => api.call('print:send', payload, {
    allowWrite: true, printer: { sendToPrinter: async (html, opts) => {
      trialRequests.push({ ...payload, html, opts })
      return { ok: true }
    } },
  }))
  ipcMain.handle('app:meta', () => ({ version: 'review', links: {} }))
  const ui = new BrowserWindow({ show: false, width: 1280, height: 900, webPreferences: {
    preload: path.join(CODE, 'electron/preload.cjs'), sandbox: false, contextIsolation: true, offscreen: true, backgroundThrottling: false } })
  ui.webContents.on('console-message', (_event, level, message) => { if (level >= 3) console.error('RENDERER_ERROR', message) })
  const evaluate = code => ui.webContents.executeJavaScript(code).catch(err => { throw Error(err.message + '\n' + code) })
  async function waitFor(code, label) {
    for (let i = 0; i < 200; i++) { if (await evaluate(code)) return; await new Promise(r => setTimeout(r, 50)) }
    const status = await evaluate(`[...document.querySelectorAll('.modal-title,.toast,.range-count,dialog[open],.draft-banner,.notice')].map(el => el.textContent.trim()).join(' / ')`)
    fs.writeFileSync(path.join(output, 'timeout.png'), (await ui.webContents.capturePage()).toPNG())
    throw new Error('UI timeout: ' + label + ' (' + status + ')')
  }
  await ui.loadURL(pathToFileURL(path.join(CODE, 'dist/index.html')).href)
  await waitFor(`document.querySelectorAll('.nav-label').length===5`, 'app tabs')
  await evaluate(`document.querySelector('[data-testid="header-help"]').click()`)
  await waitFor(`!!document.querySelector('[data-testid="header-guide"]')`, 'help menu')
  await evaluate(`document.querySelector('[data-testid="header-guide"]').click()`)
  await waitFor(`document.querySelector('.gd-body')?.textContent.includes('批量输出')`, 'offline guide')
  await evaluate(`document.querySelector('[data-testid="guide-close"]').click()`)
  check(true, 'file:// loads the user guide on demand')
  await evaluate(`document.querySelectorAll('.nav-label')[3].click()`)
  await waitFor(`!!document.querySelector('[data-testid="header-new-template"]')`, '普通模板草稿')
  await evaluate(`document.querySelector('[data-testid="header-new-template"]').click()`)
  await waitFor(`!!document.querySelector('.name-input')`, '模板名称输入框')
  await evaluate(`(() => {const el=document.querySelector('.name-input'); el.value='保留的普通草稿'; el.dispatchEvent(new Event('input'))})()`)
  await evaluate(`document.querySelectorAll('.nav-label')[4].click()`)
  await waitFor(`!!document.querySelector('.history-trigger')`, 'history button')
  check(await evaluate(`!document.querySelector('.history-modal') && !document.querySelector('.job-table')`), 'history list absent from print center document flow by default')
  const quick = `[...document.querySelectorAll('[data-testid="bundle-quick"]:enabled')].find(el=>el.parentElement.textContent.includes('review.csv'))`
  await waitFor(`!!${quick}`, '打印中心自动发现两份模板共用的名单')
  fs.writeFileSync(path.join(output, 'bundle-quick.png'), (await ui.webContents.capturePage()).toPNG())
  await evaluate(`document.querySelector('.template-picker .cs-trigger').click()`)
  await waitFor(`!!document.querySelector('.template-picker .cs-option .print-flag')`, '打印模板条目显示标记')
  const flagFor = name => `[...document.querySelectorAll('.template-picker .cs-option')].find(el=>el.textContent.includes(${JSON.stringify(name)}))?.querySelector('.print-flag')`
  check(await evaluate(`${flagFor(tpl.name)}?.textContent === '印' && ${flagFor(qrTemplate.name)}?.title.includes('姓名') &&
    !${flagFor(legacy.name)} && document.querySelector('.template-picker .template-issue')?.textContent === '需检查'`),
    '文字与二维码模板标出当前表格，未绑定名单的模板只显示提醒')
  await new Promise(resolve => setTimeout(resolve, 180))
  fs.writeFileSync(path.join(output, 'template-flags.png'), (await ui.webContents.capturePage()).toPNG())
  await evaluate(`document.querySelector('.template-picker .cs-trigger').click()`)
  await evaluate(`${quick}.click()`)
  const selectedTemplates = `[...document.querySelectorAll('[data-testid="bundle-check"]:checked')].map(el=>el.closest('article').dataset.template)`
  await waitFor(`${selectedTemplates}.length===2`, '从名单快捷入口直接显示两个模板')
  check(await evaluate(`document.querySelector('.template-picker .cs-trigger .print-flag')?.textContent === '印'`), '选中的模板保留单字印标记')
  check(await evaluate(`${selectedTemplates}.includes('${tpl.id}') && ${selectedTemplates}.includes('${qrTemplate.id}') &&
    !!document.querySelector('[data-testid="bundle-review"]:enabled')`), '两份可用模板已勾选，直接确认即可预览')
  await evaluate(`document.querySelector('[data-testid="bundle-close"]').click()`)
  await evaluate(`document.querySelector('.history-trigger').click()`)
  await waitFor(`!!document.querySelector('.history-modal .job-table')`, 'history dialog')
  check(await evaluate(`getComputedStyle(document.querySelector('.history-mask')).position==='fixed'`), 'history opens in fixed overlay, not preview layout')
  // A Windows runner may clamp a hidden window to the virtual screen, especially at 125% DPI.
  // Set the actual CSS viewport for each case, then restore the normal display for export tests.
  const viewport = ui.webContents.debugger
  viewport.attach('1.3')
  try {
    for (const width of [1280, 816]) {
      await viewport.sendCommand('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: displayScale, mobile: false })
      await waitFor(`innerWidth === ${width}`, 'history viewport ' + width)
      const rect = await evaluate(`(() => {
        const { width, left, right } = document.querySelector('.history-modal').getBoundingClientRect()
        const wrap = document.querySelector('.history-table-wrap')
        return { width, left, right, scrollable: wrap.scrollWidth > wrap.clientWidth && getComputedStyle(wrap).overflowX === 'auto' }
      })()`)
      check(rect.left >= 0 && rect.right <= width, 'history dialog fits viewport ' + width)
      if (width === 1280) {
        check(rect.width > 900, 'desktop history dialog is wide enough for the table')
        const capture = await viewport.sendCommand('Page.captureScreenshot', { format: 'png' })
        fs.writeFileSync(path.join(output, 'history-ui.png'), Buffer.from(capture.data, 'base64'))
      } else check(rect.scrollable, 'narrow history dialog scrolls the table horizontally')
    }
  } finally {
    await viewport.sendCommand('Emulation.clearDeviceMetricsOverride')
    viewport.detach()
  }
  await evaluate(`document.querySelector('.history-head > button').click()`)
  await waitFor(`!document.querySelector('.history-modal')`, 'history closed')
  check(await evaluate(`!document.querySelector('.history-modal')`), 'close button hides history dialog')
  dataset.updateCell(ds.id, 0, '姓名', '')
  await evaluate(`document.querySelector('.history-trigger').click()`)
  await waitFor(`!!document.querySelector('.history-modal .row-actions')`, 'history reopened')
  await evaluate(`(() => { const row = [...document.querySelectorAll('.history-modal tbody tr')].find(el => el.textContent.includes('旧版未绑定模板')); [...row.querySelectorAll('button')].find(el => el.textContent === '重打').click() })()`)
  await waitFor(`document.querySelector('.modal-title')?.textContent.includes('打印前校验') && document.querySelector('.range-count')?.textContent.includes('本次 1 人')`, 'legacy reprint restores the selected person')
  check(await evaluate(`!document.querySelector('.history-modal')`), '旧版未绑定模板重打恢复历史名单和原选人员')
  await evaluate(`Array.from(document.querySelectorAll('.modal-actions button')).find(el=>el.textContent==='返回补全').click()`)
  const previewPage = `document.querySelector('.preview-frame')?.contentDocument?.querySelector('.page')`
  const press = id => evaluate(`document.querySelector('[data-testid="${id}"]').click()`)
  const fieldInput = (selector, value) => evaluate(`(() => {
    const el=document.querySelector(${JSON.stringify(selector)})
    el.value=${JSON.stringify(value)}
    el.dispatchEvent(new Event('input',{bubbles:true}))
    el.dispatchEvent(new Event('change',{bubbles:true}))
  })()`)
  const sheet = `${previewPage}?.querySelector('.sheet-content')`
  await waitFor(`!!document.querySelector('[data-testid="print-toggle-paper"]:enabled') && !!${previewPage} && getComputedStyle(${previewPage}).backgroundImage!=='none'`, '套打对照预览显示底图')
  await evaluate(`document.querySelector('[data-testid="print-calibration"] summary').click()`)
  await press('calibration-move-0')
  await waitFor(`!!document.querySelector('.paper-frame') && ${sheet}?.style.left==='-0.5mm'`, '套打时纸面分层，墨迹立即左移半毫米')
  await press('calibration-move-3')
  check(await evaluate(`${sheet}.style.top==='0.5mm' && document.querySelector('[data-testid="calibration-target"]').style.marginTop==='11px' && !document.querySelector('.paper-frame').srcdoc.includes('class="sheet-content"')`), '纸面保持原位，放大定位图和墨迹同步移动')
  const compareKey = type => evaluate(`document.querySelector('[data-testid="calibration-compare"]').dispatchEvent(new KeyboardEvent('${type}',{key:' ',bubbles:true}))`)
  await compareKey('keydown')
  check(await evaluate(`${sheet}.style.left==='0mm' && ${sheet}.style.top==='0mm'`), '按住对照暂时回到原位')
  await compareKey('keyup')
  check(await evaluate(`${sheet}.style.left==='-0.5mm' && ${sheet}.style.top==='0.5mm'`), '松开对照还原偏移')
  await press('calibration-reset')
  await waitFor(`!document.querySelector('.paper-frame') && !!document.querySelector('[data-testid="print-toggle-paper"]:enabled')`, '套打归零')
  await evaluate(`document.querySelector('[data-testid="print-calibration"] summary').click()`)
  await evaluate(`document.querySelector('[data-testid="print-toggle-paper"]').click()`)
  await waitFor(`!!${previewPage} && getComputedStyle(${previewPage}).backgroundImage==='none'`, '切到预印纸实际出片')
  check(await evaluate(`!!${previewPage}.querySelector('.pf')`), '套打切到仅看出片时保留名单字段并隐藏纸面图案')
  await evaluate(`document.querySelector('.history-trigger').click()`)
  await waitFor(`!!document.querySelector('.history-modal .row-actions')`, 'history reopened after legacy reprint')
  await evaluate(`Array.from(document.querySelectorAll('.history-modal .row-actions button')).find(el => el.textContent==='重打').click()`)
  await waitFor(`Array.from(document.querySelectorAll('.modal-title')).some(el=>el.textContent.includes('打印前校验'))`, 'reprint validation')
  check(await evaluate(`!document.querySelector('.history-modal')`), 'reprint closes history before opening validation')
  await evaluate(`Array.from(document.querySelectorAll('.modal-actions button')).find(el=>el.textContent==='返回补全').click()`)
  await waitFor(`!!document.querySelector('.preview-frame') && !!document.querySelector('.range-count')`, 'print preview')
  dataset.updateCell(ds.id, 0, '姓名', 'Review1')
  const setControl = (id, value) => evaluate(`(() => {
    const el=document.querySelector('[data-testid="calibration-${id}"]')
    el.value = ${JSON.stringify(value)}
    el.dispatchEvent(new Event('input', { bubbles:true }))
    el.dispatchEvent(new Event('change', { bubbles:true }))
  })()`)
  await evaluate(`document.querySelector('[data-testid="print-calibration"] summary').click()`)
  await waitFor(`!!document.querySelector('[data-testid="print-preview-next"]:enabled')`, '能翻到第二张纸')
  await press('print-preview-next')
  await press('calibration-measure')
  await fieldInput('[data-testid="measured-x"]', 2)
  await fieldInput('[data-testid="measured-y-direction"]', -1)
  await fieldInput('[data-testid="measured-y"]', 1)
  await press('apply-correction')
  await waitFor(`${sheet}?.style.left==='-2mm' && ${sheet}?.style.top==='1mm'`, '实物偏右 2 mm、偏上 1 mm 时反向修正')
  await press('calibration-measure')
  await fieldInput('[data-testid="measured-x"]', 0.5)
  await press('apply-correction')
  check(await evaluate(`${sheet}.style.left==='-2.5mm' && ${sheet}.style.top==='1mm'`), '第二次实测只补偿余下偏差')
  const dragPoint = await evaluate(`(() => {
    const el = document.querySelector('[data-testid="calibration-target"]')
    el.scrollIntoView({ block:'center' })
    const r = el.getBoundingClientRect()
    return {x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2)}
  })()`)
  ui.webContents.sendInputEvent({ type: 'mouseMove', ...dragPoint })
  ui.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...dragPoint })
  ui.webContents.sendInputEvent({ type: 'mouseMove', x: dragPoint.x + 22, y: dragPoint.y + 22, modifiers: ['leftButtonDown'] })
  ui.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, x: dragPoint.x + 22, y: dragPoint.y + 22 })
  await waitFor(`${sheet}?.style.left==='-1.5mm' && ${sheet}?.style.top==='2mm'`, '拖动印迹一格，横向纵向均移动 1 mm')
  await setControl('name', '验收打印机')
  await setControl('x', -21)
  check(await evaluate(`document.querySelector('[data-testid="calibration-save"]').disabled`), '校准值越界时不可保存')
  await setControl('x', -2)
  await setControl('y', 1.5)
  await waitFor(`${sheet}?.style.left==='-2mm' && ${sheet}?.style.top==='1.5mm'`, '直接输入无需保存即生效')
  await press('calibration-save')
  const shifted = `!!${previewPage}?.querySelector('.sheet-content')`
  await waitFor(shifted, '应用校准后预览整页移动')
  await press('calibration-reset')
  await waitFor(`!!${previewPage} && !(${shifted})`, '归零恢复模板坐标')
  await setControl('profile', '验收打印机')
  await waitFor(`${shifted} && !!document.querySelector('[data-testid="calibration-trial"]:enabled')`, '选取方案恢复偏移')
  fs.writeFileSync(path.join(output, 'calibration.png'), (await ui.webContents.capturePage()).toPNG())
  const statsBeforeTrial = await evaluate(`document.querySelector('[data-testid="print-dataset-stats"]').textContent`)
  await press('calibration-trial')
  await waitFor(`document.querySelector('.toast')?.textContent.includes('已提交试打')`, '试打单页反馈')
  const trial = trialRequests[0]
  check(trialRequests.length === 1 && trial.trial && trial.rows.join() === '1' && trial.printOffset.x === -2 && trial.printOffset.y === 1.5 &&
    trial.html.includes('Review2') && !trial.html.includes('Review1') && trial.html.includes('class="sheet-content"') &&
    await evaluate(`document.querySelector('.range-count')?.textContent.includes('本次 20 人')`), '试打仅提交第二张纸的记录和偏移，整批范围保持 20 人')
  await press('calibration-reset')
  await evaluate(`document.querySelector('[data-testid="print-calibration"] summary').click()`)
  await waitFor(`!!document.querySelector('[data-testid="print-preview-previous"]:enabled')`, '翻回首页')
  await press('print-preview-previous')
  await waitFor(`!!${previewPage}?.textContent.includes('Review1')`, '恢复首页预览')
  const previewBefore = await evaluate(`document.querySelector('.preview-wrap').getBoundingClientRect().top`)
  await evaluate(`document.querySelector('.history-trigger').click()`)
  await waitFor(`!!document.querySelector('.history-modal')`, 'history over preview')
  check(await evaluate(`document.querySelector('.history-modal tbody tr')?.textContent.includes('恢复试打') &&
    document.querySelector('[data-testid="print-dataset-stats"]').textContent === ${JSON.stringify(statsBeforeTrial)}`),
    '试打单独记录，不计入正式出片与补打统计')
  await evaluate(`document.querySelector('.history-head > button').click()`)
  await waitFor(`!document.querySelector('.history-modal')`, 'history over preview closed')
  check(await evaluate(`document.querySelector('.preview-wrap').getBoundingClientRect().top === ${previewBefore}`), 'opening and closing history does not move the print preview')
  check(await evaluate(`(() => { const bar=document.querySelector('.range-bar'); const items=[...bar.children].filter(el=>el.offsetWidth && !el.classList.contains('tb-spacer')); return items.every(el=>Math.abs(el.getBoundingClientRect().top-items[0].getBoundingClientRect().top)<8) })()`), 'scope and record/page summary stay on one desktop row')
  fs.writeFileSync(path.join(output, 'print-preview-ui.png'), (await ui.webContents.capturePage()).toPNG())
  await evaluate(`document.querySelector('.history-trigger').click()`)
  await waitFor(`!!document.querySelector('.history-modal tbody tr')`, '试打历史')
  await evaluate(`[...document.querySelectorAll('.history-modal button')].find(el => el.textContent==='恢复试打').click()`)
  await waitFor(`${shifted} && ${previewPage}.textContent.includes('Review2') && document.querySelector('.range-count')?.textContent.includes('本次 1 人')`, '恢复试打人员和偏移')
  check(trialRequests.length === 1, '恢复试打仅进入预览，不自动提交纸张')
  await press('calibration-reset')
  await evaluate(`[...document.querySelectorAll('.range-bar button')].find(el => el.textContent==='恢复全量').click()`)
  await waitFor(`document.querySelector('.range-count')?.textContent.includes('本次 20 人') && !!${previewPage}?.textContent.includes('Review1')`, '恢复整批预览')
  const dialog = require('electron').dialog
  const originalSave = dialog.showSaveDialog
  const jointPath = path.join(output, 'joint.pdf')
  const backTemplate = templates.saveTemplate({ name: '证件背面', datasetId: ds.id, pageSize: template.pageSize,
    fields: [{ column: '姓名', kind: 'qr', qrSize: 34, x: 35, y: 45 }] })
  const other = dataset.createDemoDataset([['编号','姓名'],['1','同名']], ds.name, new Set(['姓名']))
  const otherTemplate = templates.saveTemplate({ name:'其他名单',datasetId:other.id,pageSize:template.pageSize,
    fields:[{column:'姓名',x:20,y:30,fontSize:13}] })
  const fixedOnly = templates.saveTemplate({ name:'固定宣传页',datasetId:ds.id,pageSize:template.pageSize,
    fields:[],background:'print-bg/review.png' })
  const toggleTemplate = id => evaluate(`document.querySelector('[data-template="${id}"] input[type="checkbox"]').click()`)
  try {
    dialog.showSaveDialog = async () => ({ canceled:false, filePath:jointPath })
    await evaluate(`document.querySelector('.toast button')?.click()`)
    check(await evaluate(`!document.querySelector('[data-testid=template-bundle]').getClientRects().length && !!document.querySelector('[data-testid=open-smart]').getClientRects().length`), '高级模式默认收起，保留智能补打')
    await press('more-output')
    await waitFor(`document.querySelector('[data-testid=template-bundle]').getClientRects().length > 0`, '展开更多出片')
    await press('template-bundle')
    await waitFor(`${selectedTemplates}.length===3`, '打开弹窗重新读取已保存模板')
    check(await evaluate(`${selectedTemplates}[0]==='${tpl.id}' && ${selectedTemplates}.includes('${backTemplate.id}') &&
      document.querySelectorAll('[data-testid="bundle-check"]').length===4 && !document.querySelector('[data-template="${otherTemplate.id}"]')`),
      '当前模板在首位，同名名单和同名字段不串用，另一个新保存的模板自动加载')
    check(await evaluate(`!document.querySelector('[data-template="${fixedOnly.id}"] input').checked`), '纯固定图仅供手动选择')
    await toggleTemplate(fixedOnly.id)
    check(await evaluate(`${selectedTemplates}.length===4`), '手动勾选可加入固定图')
    await press('bundle-only')
    check(await evaluate(`document.querySelector('[data-testid="bundle-review"]').disabled && ${selectedTemplates}.length===1`), '只选当前时不能误导出一份模板')
    await press('bundle-all')
    await toggleTemplate(tpl.id)
    check(await evaluate(`${selectedTemplates}.length===2 && !${selectedTemplates}.includes('${fixedOnly.id}') &&
      !!document.querySelector('[data-testid="bundle-review"]:enabled')`), '允许重新勾选任意两份名单模板')
    const alternatePath = path.join(output, 'joint-alternate.pdf')
    dialog.showSaveDialog = async () => ({ canceled:false, filePath:alternatePath })
    await press('bundle-review')
    await waitFor(`document.querySelector('[data-testid="bundle-export"]:enabled')?.textContent.includes('40 页')`, '取消当前模板后预览另两份模板')
    await press('bundle-export')
    await waitFor(`document.querySelector('.toast')?.textContent.includes('联合 PDF 已导出')`, '取消当前模板后直接导出')
    const exported = print.listJobs().slice(0,2).map(job => job.templateId)
    check(mod('pdf-merge').countPdfPagesFromFile(alternatePath) === 40 && exported.includes(qrTemplate.id) && exported.includes(backTemplate.id),
      '取消当前模板后只导出并归档勾选的两份模板')
    dialog.showSaveDialog = async () => ({ canceled:false, filePath:jointPath })
    await evaluate(`document.querySelector('.toast button')?.click()`)
    await waitFor(`!!document.querySelector('[data-testid="template-bundle"]:enabled')`, '联合导出完成')
    await press('template-bundle')
    await waitFor(`${selectedTemplates}.length===2 && !${selectedTemplates}.includes('${tpl.id}') && !!document.querySelector('[data-testid="bundle-all"]:enabled')`, '重新打开保留手动勾选结果')
    await press('bundle-all')
    await new Promise(resolve=>setTimeout(resolve,140))
    fs.writeFileSync(path.join(output, 'bundle-auto.png'), (await ui.webContents.capturePage()).toPNG())
    await press('bundle-only')
    await press('copy-output-template')
    await waitFor(`document.querySelector('[data-testid="output-draft"]')?.textContent.includes('联合 PDF') && !!document.querySelector('.name-input')`, '从联合窗口创建独立副本')
    await fieldInput('.name-input','联合副本')
    await press('save-template')
    await waitFor(`document.querySelectorAll('[data-testid="bundle-part"]').length===2`, '保存后自动回到联合窗口')
    check(templates.getTemplate(tpl.id).name === tpl.name && templates.listTemplates().some(t => t.name==='联合副本' && t.datasetId===ds.id && t.fieldCount===1),
      '保存独立副本，沿用名单和字段，原模板保持不变')
    await press('bundle-only')
    await toggleTemplate(qrTemplate.id)
    const condition = '[data-template="' + qrTemplate.id + '"] '
    await evaluate(`document.querySelector('${condition}[data-testid="bundle-filter"]').click()`)
    await fieldInput(condition + '[data-testid="condition-column"]', '编号')
    await fieldInput(condition + '[data-testid="condition-op"]', 'eq')
    await fieldInput(condition + '[data-testid="condition-value"]', '9999')
    check(await evaluate(`document.querySelector('[data-testid="bundle-review"]').disabled && document.querySelector('dialog[open]').textContent.includes('没有匹配人员')`), '条件零命中在模板旁提示，不能误导出')
    await fieldInput(condition + '[data-testid="condition-value"]', '2')
    await evaluate(`document.querySelector('${condition}[aria-label="上移模板"]').click()`)
    await evaluate(`document.querySelector('[data-testid="bundle-part"] [aria-label="下移模板"]').click()`)
    await press('new-output-template')
    await waitFor(`!!document.querySelector('[data-testid="draft-cancel"]')`, '新建联合模板')
    await press('save-template')
    await waitFor(`document.querySelector('.notice.error')?.textContent.includes('空白页')`, '防止保存空白成品')
    await press('draft-cancel')
    await waitFor(`document.querySelector('${condition}[data-testid="condition-value"]')?.value==='2'`, '不保存返回仍保留添加顺序和筛选')
    fs.writeFileSync(path.join(output, 'bundle-edit.png'), (await ui.webContents.capturePage()).toPNG())
    await press('bundle-review')
    await waitFor(`document.querySelector('[data-testid="bundle-export"]')?.textContent.includes('21 页')`, '联合预检核对两种版式的页数')
    check(await evaluate(`document.querySelector('[data-testid="bundle-count"]').textContent.includes('1 人匹配多个模板')`), '同一人员匹配多份模板时给出提示')
    await evaluate(`document.querySelectorAll('[data-testid="bundle-section"]')[1].click()`)
    await waitFor(`document.querySelector('dialog iframe')?.srcdoc.includes('data-qr=') && !!document.querySelector('[data-testid="bundle-export"]:enabled')`, '切换模板后查看二维码样张')
    check(await evaluate(`document.querySelector('[data-testid="bundle-page"]').value==='21'`), '按模板跳到准确的 PDF 起始页')
    await fieldInput('[data-testid="bundle-page"]', 20)
    await waitFor(`document.querySelector('dialog iframe')?.srcdoc.includes('Review20')`, '直接跳页跨模板预览名单末尾')
    await fieldInput('[data-testid="bundle-page"]', 21)
    await waitFor(`document.querySelector('dialog iframe')?.srcdoc.includes('data-qr=')`, '直接跳页回到二维码')
    await new Promise(resolve=>setTimeout(resolve,240))
    fs.writeFileSync(path.join(output, 'bundle.png'), (await ui.webContents.capturePage()).toPNG())
    await press('bundle-export')
    await waitFor(`document.querySelector('.toast')?.textContent.includes('联合 PDF 已导出')`, '通过界面导出联合 PDF')
    check(mod('pdf-merge').countPdfPagesFromFile(jointPath) === 21 && print.listJobs()[0].selection.join() === '1',
      '真实联合 PDF 具有 21 页，按模板分别归档并保留筛选人员')
    check(await evaluate(`!document.querySelector('dialog[open]')`), '导出后回到打印中心')
  } finally {
    dialog.showSaveDialog = originalSave
    templates.deleteTemplate(otherTemplate.id)
    dataset.deleteDataset(other.id)
  }
  const originalDialog = dialog.showOpenDialog
  const prior = print.buildBatchHtml(ds.id, tpl.id, ds.rows.map((_,i) => i).slice(2), { forBatches:true })
  print.createJob({ ...prior, templateId:tpl.id, datasetId:ds.id, mode:'print', partial:true, totalRows:20 })
  await waitFor(`!!document.querySelector('[data-testid="open-smart"]:enabled')`, '等待出片操作恢复')
  await press('open-smart')
  await waitFor(`document.querySelector('[data-testid="smart-select"]')?.textContent.includes('· 2 人')`, '智能补打忽略试打和 PDF')
  await fieldInput('[data-testid="smart-channel"]', 'pdf')
  await waitFor(`document.querySelector('[data-testid="smart-select"]')?.textContent.includes('· 0 人')`, '核对 PDF 已全部覆盖')
  await fieldInput('[data-testid="smart-channel"]', 'print')
  await waitFor(`!!document.querySelector('[data-testid="smart-select"]:enabled')`, '重新核对打印记录')
  await press('smart-select')
  await waitFor(`document.querySelector('.range-count')?.textContent.includes('本次 2 人')`, '补打选中两位人员')
  check(trialRequests.length === 1, '智能补打仅改变选择，未直接提交打印')
  const paired = path.join(output, 'paired.pdf')
  try {
    await press('open-duplex')
    check(await evaluate(`document.querySelector('[data-testid="back-template"] option[value="${qrTemplate.id}"]').disabled && !document.querySelector('[data-testid="duplex-pdf"]')`), '尺寸不符的背面不可选，不自动选错模板')
    for (const action of ['new-output-template','copy-output-template']) {
      await press(action)
      await waitFor(`!!document.querySelector('[data-testid="draft-cancel"]') && !!document.querySelector('.name-input')`, '新建或复制背面')
      check(await evaluate(`document.querySelector('[data-testid="output-draft"]').textContent.includes('制作背面') &&
        document.querySelector('.toolbar').textContent.includes('210 × 297 mm') && document.querySelector('.name-input').value.includes('背面')`),
        action + ' 自动沿用正面规格')
      await press('draft-cancel')
      await waitFor(`!!document.querySelector('[data-testid="fixed-back"]:enabled') && document.querySelector('.range-count')?.textContent.includes('本次 2 人')`, '取消制作背面保留当前人员')
    }
    dialog.showOpenDialog = async () => ({canceled:false,filePaths:[path.join(data,'print-bg/review.png')]})
    await press('fixed-back')
    await waitFor(`document.querySelector('[data-testid="output-draft"]')?.textContent.includes('制作背面') && !!document.querySelector('.name-input')`, '上传固定背面进入编辑器')
    await fieldInput('.name-input','固定背面')
    await waitFor(`document.querySelector('.fixed-preview img')?.naturalWidth > 0`, '固定背面图片可见')
    fs.writeFileSync(path.join(output, 'draft.png'), (await ui.webContents.capturePage()).toPNG())
    await press('save-template')
    await waitFor(`!!document.querySelector('[data-testid="duplex-pdf"]:enabled') && document.querySelector('dialog[open]').textContent.includes('所有人相同')`, '固定背面保存后立即配对预览')
    const fixed = templates.listTemplates().find(t => t.name==='固定背面')
    check(fixed.fixedOnly && fixed.paper.w===210 && fixed.paper.h===297 && fixed.datasetId===ds.id && await evaluate(`document.querySelector('[data-testid="back-template"]').value==='${fixed.id}'`),
      '固定背面无需变量字段，自动沿用正面尺寸、名单和选择')
    const fixedPath = path.join(output,'fixed.pdf')
    dialog.showSaveDialog = async () => ({canceled:false,filePath:fixedPath})
    await press('duplex-pdf')
    await waitFor(`document.querySelector('.toast')?.textContent.includes('双面 PDF 已导出') && !!document.querySelector('[data-testid="open-duplex"]:enabled')`, '真实固定背面双面 PDF')
    check(mod('pdf-merge').countPdfPagesFromFile(fixedPath)===4 && print.listJobs()[0].duplex.backTemplateId===fixed.id, '两位人员各有固定背面，历史保留模板')
    await press('open-duplex')
    await fieldInput('[data-testid="back-template"]', backTemplate.id)
    await fieldInput('[data-testid="duplex-edge"]', 'shortEdge')
    await waitFor(`!!document.querySelector('[data-testid="duplex-pdf"]:enabled') && document.querySelectorAll('dialog iframe').length===2`, '正反面对照预览')
    await new Promise(resolve => setTimeout(resolve, 240))
    fs.writeFileSync(path.join(output, 'duplex.png'), (await ui.webContents.capturePage()).toPNG())
    dialog.showSaveDialog = async () => ({ canceled:false, filePath:paired })
    await press('duplex-pdf')
    await waitFor(`document.querySelector('.toast')?.textContent.includes('双面 PDF 已导出') && !!document.querySelector('[data-testid="open-duplex"]:enabled')`, '真实双面 PDF')
    check(mod('pdf-merge').countPdfPagesFromFile(paired) === 4 && print.listJobs()[0].duplex.edge==='shortEdge', '双面 PDF 共四页，保留翻页设置')
    await evaluate(`document.querySelector('.history-trigger').click()`)
    await waitFor(`!!document.querySelector('.history-modal .row-actions')`, '双面历史')
    await evaluate(`Array.from(document.querySelectorAll('.history-modal .row-actions button')).find(el => el.textContent==='重打').click()`)
    await waitFor(`!!document.querySelector('[data-testid="duplex-print"]:enabled')`, '双面重打恢复对照预览')
    await press('duplex-print')
    await waitFor(`document.querySelector('.toast')?.textContent.includes('已提交双面打印任务')`, '发送给模拟打印机')
    const request = trialRequests.at(-1)
    check(request.opts.duplexMode === 'shortEdge' && request.rows.join() === '0,1' &&
      (request.html.match(/class="sheet-content (front|back)"/g) || []).map(v=>v.split(' ')[1]).join() === 'front",back",front",back"',
      '模拟打印机收到正反交错页和正确的双面模式')
    dialog.showOpenDialog = async () => ({ canceled:false, filePaths:[output] })
    await waitFor(`!!document.querySelector('[data-testid="open-groups"]:enabled')`, '等待双面输出结束')
    await press('open-groups')
    await fieldInput('[data-testid="group-column"]', '姓名')
    await waitFor(`!!document.querySelector('[data-testid="group-export"]:enabled')`, '分组预检')
    await press('group-export')
    await waitFor(`document.querySelector('.toast')?.textContent.includes('分组 PDF 已导出')`, '真实分组 PDF')
    const folder = path.join(output, fs.readdirSync(output).find(f => f.startsWith('分组PDF-')))
    check(fs.readdirSync(folder).sort().join() === '001-Review1.pdf,002-Review2.pdf' &&
      fs.readdirSync(folder).every(f => mod('pdf-merge').countPdfPagesFromFile(path.join(folder,f))===1),
      '分组输出仅含勾选人员，每组独立成页')
  } finally { dialog.showSaveDialog = originalSave; dialog.showOpenDialog = originalDialog }
  await waitFor(`!!document.querySelector('[data-testid="open-groups"]:enabled')`, '等待分组输出结束')
  await evaluate(`[...document.querySelectorAll('.range-bar button')].find(el => el.textContent==='恢复全量').click()`)
  await waitFor(`document.querySelector('.range-count')?.textContent.includes('本次 20 人')`, '双面和分组后恢复全部人员')
  const zoomFiles = []
  try {
    for (const zoom of [25, 50, 125]) {
      await evaluate(`document.querySelector('.preview-bar .cs-trigger').click()`)
      await waitFor(`!!document.querySelector('.preview-bar .cs-option')`, 'preview zoom menu')
      await evaluate(`Array.from(document.querySelectorAll('.preview-bar .cs-option')).find(el=>el.textContent.trim()==='${zoom}%').click()`)
      await waitFor(`document.querySelector('.preview-frame').style.transform==='scale(${zoom / 100})'`, 'preview zoom applied')
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path.join(output, 'zoom-' + zoom)] })
      const result = await evaluate(`window.printpress.printExportImages(${JSON.stringify({ datasetId: ds.id, templateId: tpl.id, rows: [1], field1: '编号', field2: '姓名', outputDpi: 150 })})`)
      zoomFiles.push(result.files[0])
    }
  } finally { dialog.showOpenDialog = originalDialog }
  check(zoomFiles.slice(1).every(file => fs.readFileSync(zoomFiles[0]).equals(fs.readFileSync(file))), '25%, 50% and 125% preview zoom produce byte-identical PNG through actual IPC')
  const canceledDir = path.join(output, 'ui-canceled')
  const countBeforeUi = dataset.listDatasets().find(d => d.id === ds.id).printCount
  try {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path.join(output, 'ui-full')] })
    check(await evaluate(`!document.querySelector('[data-testid="print-output-settings"]').open && document.querySelector('[data-testid="print-output-settings"] summary').textContent.includes('PNG')`), '出片设置默认收起并显示当前格式')
    await evaluate(`document.querySelector('[data-testid="print-output-settings"] summary').click()`)
    await waitFor(`document.querySelector('[data-testid="print-output-settings"]').open`, '展开出片设置')
    await evaluate(`document.querySelector('.toolbar-row-output .toolbar-control .cs-trigger').click()`)
    await waitFor(`!!document.querySelector('.toolbar-row-output .cs-option')`, 'output DPI menu')
    await evaluate(`Array.from(document.querySelectorAll('.toolbar-row-output .cs-option')).find(el=>el.textContent.includes('150')).click()`)
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [canceledDir] })
    await evaluate(`document.querySelector('.toolbar-actions button').click()`)
    await waitFor(`!!document.querySelector('[data-testid="print-cancel"]:enabled')`, 'image cancellation enabled')
    await evaluate(`document.querySelector('[data-testid="print-cancel"]').click()`)
    await waitFor(`document.querySelector('.toast')?.textContent.includes('已取消导出，保留')`, 'image cancellation complete')
    const interruptedUi = print.listJobs()[0]
    check(interruptedUi.status === 'canceled' && interruptedUi.completedCount > 0 && interruptedUi.completedCount < 20 &&
      interruptedUi.completedCount === fs.readdirSync(canceledDir).length &&
      dataset.getDataset(ds.id).printCount === countBeforeUi, 'cancel keeps completed files and leaves full print status unchanged')
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path.join(output, 'ui-full')] })
    await evaluate(`document.querySelector('.toolbar-actions button').click()`)
    await waitFor(`document.querySelector('.toast')?.textContent.includes('已导出 20 张 PNG')`, 'PNG button exports all rows')
    await waitFor(`document.querySelector('[data-testid="print-dataset-stats"]')?.textContent.includes('已导出图片')`, 'live image export status, distinct from submitting a print job')
    check(dataset.listDatasets().find(d => d.id === ds.id).printCount === countBeforeUi + 1, 'actual PNG button marks full dataset after success')
    await evaluate(`document.querySelector('.history-trigger').click()`)
    await waitFor(`document.querySelector('.history-modal tbody tr')?.textContent.includes('导出 PNG')`, 'live PNG history refreshed')
    check(print.listJobs()[0].mode === 'images' && print.listJobs()[0].recordCount === 20, 'PNG success immediately refreshes the history dialog')
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path.join(output, 'ui-png-reprint')] })
    await evaluate(`(() => { const row=[...document.querySelectorAll('.history-modal tbody tr')].find(el=>el.textContent.includes('导出 PNG') && el.querySelector('.partial-tag')?.textContent.includes('部分 1/20')); [...row.querySelectorAll('button')].find(el=>el.textContent==='重打').click() })()`)
    await waitFor(`!document.querySelector('.history-modal') && document.querySelector('.toast')?.textContent.includes('已导出 1 张 PNG')`, 'PNG history reprint')
    const repeated = print.listJobs()[0]
    check(repeated.mode === 'images' && repeated.recordCount === 1 && repeated.outputDpi === 150 && repeated.imageNameFields.join(',') === '编号,姓名',
      'PNG history reprint preserves PNG format, naming fields, DPI and partial scope')
  } finally { dialog.showOpenDialog = originalDialog }
  try {
    async function pickImageFormat(label) {
      await evaluate(`document.querySelector('[data-testid="print-image-format"] .cs-trigger').click()`)
      await waitFor(`!!document.querySelector('[data-testid="print-image-format"] .cs-option')`, 'image format menu')
      await evaluate(`Array.from(document.querySelectorAll('[data-testid="print-image-format"] .cs-option')).find(el=>el.textContent.trim()===${JSON.stringify(label)}).click()`)
    }
    await pickImageFormat('JPG / JPEG')
    await waitFor(`document.querySelector('.toolbar-actions button').textContent.includes('JPG')`, 'JPG selection reflected in export button')
    await evaluate(`(() => {const el=document.querySelector('[data-testid="print-image-quality"]');el.value='73';el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));})()`)
    const jpegDir = path.join(output, 'ui-jpeg')
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [jpegDir] })
    await evaluate(`document.querySelector('.toolbar-actions button').click()`)
    await waitFor(`document.querySelector('.toast')?.textContent.includes('已导出 1 张 JPG')`, 'UI exports JPG selected rows')
    const jpegJob = print.listJobs()[0]
    check(jpegJob.imageFormat === 'jpeg' && jpegJob.imageQuality === 73 && jpegJob.partial, 'JPG history retains format, quality and scope')
    const jpegPath = path.join(jpegDir, fs.readdirSync(jpegDir).find(f => f.endsWith('.jpg')))
    const jpegBytes = fs.readFileSync(jpegPath), jpegSize = mod('images').imageSizeFromBuffer(jpegBytes)
    check(jpegBytes[0] === 0xff && jpegBytes[1] === 0xd8 && jpegSize.width === Math.ceil(210 / 25.4 * 150) && jpegSize.height === Math.ceil(297 / 25.4 * 150), 'JPG extension, real encoding and dimensions match')
    const jpegPixel = pixel(nativeImage.createFromBuffer(jpegBytes), Math.floor(jpegSize.width * .05), Math.floor(jpegSize.height * .05))
    check(jpegPixel[2] > 220 && jpegPixel[1] < 35 && jpegPixel[0] < 35 && jpegPixel[3] === 255, 'JPG preserves red artwork and opaque background')
    check(jpegBytes.toString('latin1', 6, 11) === 'JFIF\0' && jpegBytes[13] === 1 && jpegBytes.readUInt16BE(14) === 150 && jpegBytes.readUInt16BE(16) === 150, 'JPG records chosen DPI in JFIF')
    const collisionJpeg = await api.call('print:exportImages', { datasetId: ds.id, templateId: tpl.id, rows: [1], field1: '编号', field2: '姓名', outputDpi: 150, format: 'jpg', quality: 73, outputDir: jpegDir }, { allowWrite: true, printer, emit: () => {} })
    check(collisionJpeg.files[0].endsWith(' (2).jpg') && fs.readFileSync(jpegPath).equals(jpegBytes), 'JPG collision never overwrites an existing image')
    await pickImageFormat('PNG')
    check(await evaluate(`!document.querySelector('[data-testid="print-image-quality"]')`), 'lossless PNG has no quality control')
    await evaluate(`document.querySelector('.history-trigger').click()`)
    await waitFor(`Array.from(document.querySelectorAll('.history-modal tbody tr')).some(row=>row.textContent.includes('导出 JPG'))`, 'JPG appears in history')
    const jpegReprintDir = path.join(output, 'ui-jpeg-reprint')
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [jpegReprintDir] })
    await evaluate(`(() => {const row=[...document.querySelectorAll('.history-modal tbody tr')].find(el=>el.textContent.includes('导出 JPG'));[...row.querySelectorAll('button')].find(el=>el.textContent==='重打').click()})()`)
    await waitFor(`!document.querySelector('.history-modal') && document.querySelector('.toast')?.textContent.includes('已导出 1 张 JPG')`, 'JPG history reprint')
    for (let i = 0; i < 200 && (!fs.existsSync(jpegReprintDir) || fs.readdirSync(jpegReprintDir).length === 0); i++) await new Promise(r => setTimeout(r, 50))
    check(fs.existsSync(jpegReprintDir) && fs.readdirSync(jpegReprintDir).some(f => f.endsWith('.jpg')), 'JPG reprint writes a new JPG file')
    check(print.listJobs()[0].imageFormat === 'jpeg' && print.listJobs()[0].imageQuality === 73, 'reprint restores JPG and original quality')
    await pickImageFormat('WEBP')
    check(await evaluate(`document.querySelector('.format-note')?.textContent.includes('不写入 DPI') && Number(document.querySelector('[data-testid="print-image-quality"]').value)===80`), 'WebP explains DPI metadata and uses its default quality')
    const webpDir = path.join(output, 'ui-webp')
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [webpDir] })
    await evaluate(`document.querySelector('.toolbar-actions button').click()`)
    await waitFor(`document.querySelector('.toast')?.textContent.includes('已导出 1 张 WEBP')`, 'UI exports WebP selected rows')
    const webpPath = path.join(webpDir, fs.readdirSync(webpDir).find(f => f.endsWith('.webp')))
    const webpBytes = fs.readFileSync(webpPath), webpSize = mod('images').imageSizeFromBuffer(webpBytes)
    check(webpBytes.toString('ascii', 0, 4) === 'RIFF' && webpBytes.toString('ascii', 8, 12) === 'WEBP' && webpSize.width === jpegSize.width && webpSize.height === jpegSize.height, 'WebP has real encoding and selected output dimensions')
    const webpPixel = await evaluate(`new Promise((resolve,reject)=>{const img=new Image();img.onload=()=>{const c=document.createElement('canvas');c.width=img.width;c.height=img.height;const ctx=c.getContext('2d');ctx.drawImage(img,0,0);resolve([...ctx.getImageData(Math.floor(img.width*.05),Math.floor(img.height*.05),1,1).data])};img.onerror=()=>reject(Error('WebP decode failed'));img.src=${JSON.stringify(`data:image/webp;base64,${webpBytes.toString('base64')}`)}})`)
    check(webpPixel[0] > 220 && webpPixel[1] < 35 && webpPixel[2] < 35 && webpPixel[3] === 255, 'WebP decodes to the intended red artwork and opaque background')
    check(print.listJobs()[0].imageFormat === 'webp' && print.listJobs()[0].imageQuality === 80, 'WebP history stores the selected format and quality')
    await assert.rejects(api.call('print:exportImages', { datasetId: ds.id, templateId: tpl.id, rows: [1], field1: '编号', field2: '姓名', outputDir: webpDir, format: 'bmp' }, { allowWrite: true, printer }), /不支持的出图格式/)
    await assert.rejects(api.call('print:exportImages', { datasetId: ds.id, templateId: tpl.id, rows: [1], field1: '编号', field2: '姓名', outputDir: webpDir, format: 'jpg', quality: 101 }, { allowWrite: true, printer }), /质量/)
    await assert.rejects(api.call('print:exportImages', { datasetId: ds.id, templateId: tpl.id, rows: [1], field1: '编号', field2: '姓名', outputDir: path.join(output, 'wrong-format'), format: 'jpg' }, {
      allowWrite: true, printer: { exportPng: async (_html, target) => { fs.writeFileSync(target, firstBytes); return { path: target } } }, emit: () => {},
    }), /图片未成功写入磁盘/)
    check(print.listJobs()[0].status === 'failed' && print.listJobs()[0].completedCount === 0, 'incorrect image signature records failure instead of success')
    check(true, 'unsupported formats and invalid quality are rejected')
    await evaluate(`document.querySelector('.history-trigger').click()`)
    await waitFor(`[...document.querySelectorAll('.resume-item')].some(el => el.textContent.includes('ui-canceled'))`, 'canceled image batch visible')
    const existing = fs.readdirSync(canceledDir).map(name => [name, fs.statSync(path.join(canceledDir, name)).mtimeMs])
    await evaluate(`[...document.querySelectorAll('.resume-item')].find(el => el.textContent.includes('ui-canceled')).querySelector('button').click()`)
    await waitFor(`document.querySelector('.toast')?.textContent.includes('续出完成')`, 'resume canceled image batch')
    check(fs.readdirSync(canceledDir).length === 20 && existing.every(([name, time]) => fs.statSync(path.join(canceledDir, name)).mtimeMs === time),
      'resume verified all prior images, retained timestamps, and published exactly 20 images')
  } finally { dialog.showOpenDialog = originalDialog }
  await evaluate(`document.querySelectorAll('.nav-label')[3].click()`)
  await waitFor(`!!document.querySelector('.tpl-tabs')`, 'template page')
  check(await evaluate(`document.querySelector('.name-input')?.value==='保留的普通草稿'`), '制作背面和联合模板未覆盖普通编辑器的草稿')
  await evaluate(`document.querySelectorAll('.tpl-tabs button')[1].click()`)
  await waitFor(`Array.from(document.querySelectorAll('.tpl-name')).some(el=>el.textContent==='PNG 20 rows review')`, 'user template')
  await evaluate(`Array.from(document.querySelectorAll('.tpl-item')).find(el=>el.querySelector('.tpl-name')?.textContent==='PNG 20 rows review').click()`)
  await waitFor(`!!document.querySelector('.palette-toggle') && document.querySelectorAll('.palette-chip').length>0`, 'field panel')
  check(await evaluate(`document.querySelector('.template-canvas-frame .field-box')?.textContent.includes('Review1') &&
    !document.querySelector('[data-testid="template-sample-row"], [aria-label="上一条样张"], [aria-label="下一条样张"]')`),
    '模板页使用首条记录排版，不显示样张切换控件')
  await evaluate(`document.querySelector('.palette-toggle').click()`)
  await waitFor(`document.querySelector('.palette-toggle').getAttribute('aria-expanded')==='false'`, 'fields collapsed')
  check(await evaluate(`document.querySelectorAll('.palette-chip').length===0 && document.querySelector('.palette-toggle').textContent==='展开字段'`), 'one-click collapse hides the field list')
  await evaluate(`document.querySelector('.palette-toggle').click()`)
  await waitFor(`document.querySelector('.palette-toggle').getAttribute('aria-expanded')==='true'`, 'fields expanded')
  check(await evaluate(`document.querySelectorAll('.palette-chip').length>0`), 'one-click expand restores the field list')
  await evaluate(`document.querySelector('.palette-chip').click()`)
  await fieldInput('[data-testid="field-kind"]','qr')
  await fieldInput('[data-testid="field-qr-size"]', 18)
  await fieldInput('[data-testid="condition-column"]','编号')
  await fieldInput('[data-testid="condition-op"]','eq')
  await fieldInput('[data-testid="condition-value"]','2')
  await waitFor(`document.querySelector('[data-testid="field-rule-result"]')?.textContent.includes('不输出') && document.querySelector('.field-box.selected .qr-code')?.naturalWidth > 0`, '模板中淡显未命中条件的二维码')
  await fieldInput('[data-testid="condition-value"]','1')
  check(await evaluate(`document.querySelector('[data-testid="field-rule-result"]').textContent.includes('满足条件') && document.querySelector('.field-box.selected').style.opacity===''`), '调整显示条件后，同一条排版示例即时更新二维码状态')
  // Exercise the new dialogs over real preload/IPC. Use isolated test data only.
  const clickLabel = (label, selector = 'button') => evaluate(`Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(el=>el.textContent.trim()===${JSON.stringify(label)}).click()`)
  await evaluate(`document.querySelectorAll('.nav-label')[4].click()`)
  await waitFor(`!!document.querySelector('.range-count') && Array.from(document.querySelectorAll('.range-bar button')).some(b => b.textContent === '出片预检' && !b.disabled)`, 'preflight ready')
  await waitFor(`!!document.querySelector('.preview-frame') && !document.querySelector('.photo-preflight-error')`, 'return to print')
  await clickLabel('出片预检')
  await waitFor(`!!document.querySelector('dialog[open] nav button,dialog[open] [role="alert"]')`, 'preflight samples')
  const summary = await evaluate(`document.querySelector('dialog[open]').textContent`)
  check(summary.includes('行需核对'), 'preflight computes samples from real fonts and records ' + summary.slice(0,80))
  await clickLabel('关闭','dialog[open] button')
  await evaluate(`document.querySelectorAll('.nav-label')[0].click()`)
  await waitFor(`Array.from(document.querySelectorAll('button')).some(b => b.textContent === '增量更新')`, 'merge button')
  const patch = path.join(temp, 'patch.csv')
  fs.writeFileSync(patch,'编号,姓名\n1,Review1Updated')
  try {
    dialog.showOpenDialog = async () => ({ canceled:false, filePaths:[patch] })
    await clickLabel('增量更新')
    await waitFor(`!!document.querySelector('dialog[open] fieldset')`,'merge dialog')
    await clickLabel('选择更新表','dialog[open] button')
    await waitFor(`document.querySelector('dialog[open]')?.textContent.includes('patch.csv')`,'selected patch')
    await clickLabel('预览差异','dialog[open] button')
    await waitFor(`!!document.querySelector('dialog[open] section,dialog[open] [role="alert"]')`,'merge preview')
    const diff = await evaluate(`document.querySelector('dialog[open]').textContent`)
    check(diff.includes('修改 1') && diff.includes('Review1Updated'), 'preview field changes before merge ' + diff.slice(-150))
    await clickLabel('确认更新','dialog[open] button')
    await waitFor(`!document.querySelector('dialog[open]')`, 'merge committed')
    check(dataset.getDataset(ds.id).rows[0]['姓名'] === 'Review1Updated', 'merge applies selected patch to the existing dataset')
    const saves = path.join(temp,'backups')
    fs.mkdirSync(saves)
    dialog.showOpenDialog = async () => ({ canceled:false, filePaths:[saves] })
    await clickLabel('备份与恢复')
    await waitFor(`!!document.querySelector('dialog[open] footer')`, 'backup dialog')
    await clickLabel('创建本地备份','dialog[open] button')
    await waitFor(`!!document.querySelector('dialog[open] section strong,dialog[open] [role="alert"]')`, 'backup finished')
    const message = await evaluate(`document.querySelector('dialog[open]').textContent`)
    check(message.includes('备份完成') && fs.readdirSync(saves).length === 1, 'backup via real GUI ' + message.slice(-125))
    const locations = [path.join(saves,fs.readdirSync(saves)[0]),saves]
    dialog.showOpenDialog = async () => ({ canceled:false, filePaths:[locations.shift()] })
    await clickLabel('恢复到新目录','dialog[open] button')
    await waitFor(`!!document.querySelector('dialog[open] section strong,dialog[open] [role="alert"]')`, 'restore finished')
    const restored = await evaluate(`document.querySelector('dialog[open]').textContent`)
    check(restored.includes('副本已恢复') && fs.readdirSync(saves).length === 2, 'restored copy separate from live data ' + restored.slice(-125))
  } finally { dialog.showOpenDialog = originalDialog }
  ui.destroy()
  console.log('PRINT_IMAGES_REVIEW_PASS', evidence.checks.length)
}
main().then(() => { evidence.ok = true; clearTimeout(watchdog); fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(evidence, null, 2)); app.exit(0) })
  .catch(err => { evidence.ok = false; evidence.error = err.stack; console.error(err.stack); fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(evidence, null, 2)); clearTimeout(watchdog); app.exit(1) })
