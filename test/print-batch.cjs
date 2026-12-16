/** Batch orchestration: complete paper boundaries, cancellation, real PDF merge and API history. */
const assert = require('assert/strict')
const fs = require('fs')
const path = require('path')
const { rmDeep } = require('./helpers/rm.cjs')
const tmp = fs.mkdtempSync(path.join(__dirname, '.tmp-print-batch-'))
process.env.PRINTPRESS_DATA_DIR = path.join(tmp, 'data')
const store = require('../electron/store.cjs')
const domain = require('../electron/print.cjs')
const batch = require('../electron/print-batch.cjs')
const api = require('../electron/api.cjs')
const { buildPdf, readPdfLike, payloadsOf } = require('./helpers/pdf-fixture.cjs')
const { countPdfPagesFromFile } = require('../electron/pdf-merge.cjs')
let checks = 0
const check = (value, label) => { assert.ok(value, label); checks++; console.log('  ok -', label) }
const pageCount = html => (html.match(/class="page"/g) || []).length
store.saveJson('datasets', [{ id: 'ds_batch', name: '分批名单', columns: [{ key: 'name', alias: '姓名', printOn: true }], rows: Array.from({ length: 250 }, (_, i) => ({ name: `人员${i}` })) }])
const template = require('../electron/templates.cjs').saveTemplate({ name: '分批模板', datasetId: 'ds_batch', pageSize: 'a4-portrait', fields: [{ key: 'name', x: 30, y: 20, w: 50, fontSize: 12 }] })
const base = { domain, datasetId: 'ds_batch', templateId: template.id, batches: domain.planBatches(250, null), savePath: path.join(tmp, 'result.pdf') }
function printer(fault = {}) {
  const partitions = [], sends = []
  let calls = 0
  return {
    partitions, sends,
    async printToPdfBuffer(html, opts) {
      calls++; partitions.push(opts.partition)
      if (fault.failOn === calls) throw Error('injected failure')
      if (fault.before) await fault.before(calls)
      return fault.badOn === calls ? Buffer.from('bad PDF') : buildPdf({ tag: `batch${calls}`, pages: pageCount(html) + (fault.extraOn === calls ? 1 : 0) })
    },
    async exportPdf(html, target) { fs.writeFileSync(target, buildPdf({ tag: 'single', pages: pageCount(html) })); return { ok: true, path: target, bytes: fs.statSync(target).size } },
    async sendToPrinter(html, opts) { sends.push(opts); return { ok: fault.failSendOn !== sends.length, error: 'injected print failure' } },
  }
}
async function run() {
  check(domain.planBatches(250, null).map(b => b.rows).join() === '100,100,50', '单页按100/100/50切批')
  const grid = { enabled: true, perPage: 8 }
  check(domain.planBatches(250, grid).map(b => b.pages).join() === '13,13,6', '多联整纸边界与尾批页数')
  check(domain.planBatches(5, grid, 2).length === 1 && domain.planBatches(0, null).length === 0, '小批与空作业边界')
  const ds = require('../electron/dataset.cjs').getDataset('ds_batch')
  const scope = domain.resolveScope(ds, { rows: [9, 2, 20], range: { from: 1, to: 2 } })
  check(scope.selection.join() === '2,9,20' && scope.rowIndexes.join() === '9', '切片保留整次选择和绝对行号')
  check(domain.resolveScope(ds, { range: { from: 100, to: 200 } }).selection === null, '全量切片不误判为部分出片')
  assert.throws(() => domain.resolveScope(ds, { range: { from: 250, to: 250 } }), /为空/)
  const preview = domain.buildBatchHtml('ds_batch', template.id, null, { previewPage: 12 })
  check(pageCount(preview.html) === 1 && preview.pageCount === 250 && preview.recordCount === 250 && preview.html.includes('人员12'), '分页预览只渲染指定纸张且保留总统计')
  check(pageCount(domain.buildBatchHtml('ds_batch', template.id).html) === 250, '完整导出不受预览分页影响')
  const gridTpl = require('../electron/templates.cjs').saveTemplate({ name: '多联模板', datasetId: 'ds_batch', pageSize: 'a4-portrait', layout: { mode: 'grid', itemW: 90, itemH: 60 }, fields: [{ key: 'name', x: 30, y: 20, w: 50, fontSize: 12 }] })
  const gridBuilt = domain.buildBatchHtml('ds_batch', gridTpl.id)
  check(gridBuilt.layout.perPage === 8 && domain.planBatches(250, gridBuilt.layout).map(b=>b.pages).join()==='13,13,6', '实际多联模板元数据用于整纸切批')
  const gridPreview = domain.buildBatchHtml('ds_batch', gridTpl.id, null, { previewPage: 31 })
  check(gridPreview.pageCount===32 && pageCount(gridPreview.html)===1 && gridPreview.html.includes('人员248') && !gridPreview.html.includes('人员247'), '多联末页预览保持余数和正确记录范围')
  const p = printer(), events = []
  const r = await batch.exportPdfBatched({ ...base, printer: p, onProgress: e => events.push(e.phase) })
  check(r.pages === 250 && countPdfPagesFromFile(base.savePath) === 250, '真实合并产物250页完整')
  check(new Set(p.partitions).size === 3 && events.at(-1) === 'publish', '每批独立会话且最后发布')
  const payloads = payloadsOf(readPdfLike(fs.readFileSync(base.savePath)))
  check(payloads[99].includes('batch1-page-100') && payloads[100].includes('batch2-page-1') && payloads[249].includes('batch3-page-50'), '独立解析器核对跨批页序')
  check(!fs.readdirSync(tmp).some(f => f.startsWith('.printpress-tmp-')), '成功后临时件清零')
  for (const fault of [{ failOn: 1 }, { failOn: 2 }, { extraOn: 2 }, { badOn: 2 }]) {
    const target = path.join(tmp, 'existing.pdf')
    fs.writeFileSync(target, 'existing output')
    await assert.rejects(batch.exportPdfBatched({ ...base, savePath: target, printer: printer(fault) }))
    check(fs.readFileSync(target, 'utf8') === 'existing output' && !fs.readdirSync(tmp).some(f => f.startsWith('.printpress-tmp-')), '失败不覆盖已有文件并清理临时件 '+JSON.stringify(fault))
  }
  for (const cancelPhase of ['batch-done', 'merge']) {
    let canceled = false
    const target = path.join(tmp, `canceled-${cancelPhase}.pdf`)
    await assert.rejects(batch.exportPdfBatched({ ...base, savePath: target, printer: printer(), shouldCancel: () => canceled, onProgress: e => { if (e.phase === cancelPhase) canceled = true } }), e => e.canceled)
    check(!fs.existsSync(target) && !fs.readdirSync(tmp).some(f => f.startsWith('.printpress-tmp-')), '取消于'+cancelPhase+'不发布半成品')
  }
  const send = printer()
  await batch.sendToPrinterBatched({ ...base, printer: send, silent: false })
  check(send.sends.map(o => o.silent).join() === 'false,false,false', '非静默打印每批确认设备，不切换到默认打印机')
  let cancelSend = false
  await assert.rejects(batch.sendToPrinterBatched({ ...base, printer: printer(), shouldCancel: () => cancelSend, onProgress: e => { if (e.phase === 'submit-done') cancelSend = true } }), e => e.canceled && e.submitted === 1)
  check(true, '直打取消保留已提交批数')
  await assert.rejects(batch.sendToPrinterBatched({ ...base, printer: printer({ failSendOn: 2 }) }), /前 1 批已提交/)
  const params = { datasetId: 'ds_batch', templateId: template.id, savePath: path.join(tmp, 'api.pdf'), jobKey: 'test-job' }
  const apiEvents = []
  await api.call('print:exportPdf', params, { allowWrite: true, printer: printer(), emit: (channel, e) => apiEvents.push(e) })
  check(domain.listJobs()[0].status === 'ok' && apiEvents.every(e => e.jobKey === params.jobKey), 'API分批成功留痕和进度关联')
  check(api.call('print:cancel', { jobKey: params.jobKey }, { allowWrite: true }).ok === false, '结束任务不可取消')
  await assert.rejects(api.call('print:exportPdf', { ...params, savePath: path.join(tmp, 'api-cancel.pdf') }, { allowWrite: true, printer: printer(), emit: (ch, e) => { if (e.phase === 'batch-done') api.call('print:cancel', { jobKey: params.jobKey }, { allowWrite: true }) } }), e => e.canceled)
  check(domain.listJobs()[0].status === 'canceled', 'API取消留痕为canceled')
  await assert.rejects(api.call('print:exportPdf', params, { allowWrite: true, printer: printer({ failOn: 2 }) }))
  check(domain.listJobs()[0].status === 'failed', 'API失败留痕为failed')
  const savedDatasets = store.loadJson('datasets')
  await assert.rejects(api.call('print:exportPdf', params, { allowWrite: true, printer: printer(), emit: (ch,e)=>{if(e.phase==='batch-done'){const changed=store.loadJson('datasets');changed[0].rows[0].name='changed';store.saveJson('datasets',changed)}} }), /发生变化/)
  store.saveJson('datasets', savedDatasets)
  check(true, '分批期间输入变化时停止，不混用前后名单内容')
  await api.call('print:exportPdf', { ...params, rows: [0, 1], savePath: path.join(tmp, 'single.pdf') }, { allowWrite: true, printer: printer() })
  check(countPdfPagesFromFile(path.join(tmp, 'single.pdf')) === 2, '单批兼容出口')

  const sends = printer()
  const ctx = { allowWrite: true, printer: sends }
  for (const rows of [1, '1', false, [null], [false], [''], [0, {}]]) {
    await assert.rejects(api.call('print:send', { ...params, rows }, ctx), /行号/)
  }
  check(sends.sends.length === 0, '错误范围不会扩大为全量，也不会选中首行')
  const subset = await api.call('print:send', { ...params, rows: ['1'] }, ctx)
  check(subset.scope.selected === 1 && subset.scope.partial, '数字字符串数组仍按指定人员出片')

  const templates = require('../electron/templates.cjs')
  const over = templates.saveTemplate({ ...gridTpl, id: undefined, name: '多联套打', background: 'print-bg/preprint.png',
    overprint: true, layout: { ...gridTpl.layout, showCutMarks: true } })
  const selected = { datasetId: ds.id, templateId: over.id, rows: [8, 9], showPaper: true }
  const reference = api.call('print:generate', { ...selected, previewOnly: true }, ctx)
  check(reference.showPaper && reference.html.includes('preprint.png') && reference.html.includes('class="cell cut"'), '套打对照预览可显示预印纸和多联裁线')
  const printOffset = { x: -2, y: 1.5 }
  const ink = api.call('print:generate', { ...selected, printOffset }, ctx)
  const image = domain.buildBatchHtml(ds.id, over.id, [8], { forImages: true, showPaper: true }).renderImageRow(0)
  for (const html of [ink.html, ink.snapshotHtml, image.html]) {
    assert.match(html, /人员8/)
    assert.doesNotMatch(html, /preprint.png|class="cell cut"|sheet-content/)
  }
  check(ink.overprint && !ink.showPaper, '正式出片、历史和图片不带对照底图、裁线或预览偏移')
  const submitted = []
  const deviceCtx = { allowWrite: true, printer: { sendToPrinter: async html => { submitted.push(html); return { ok: true } } } }
  const trial = { ...selected, trial: true, printOffset }
  const printCount = require('../electron/dataset.cjs').getDataset(ds.id).printCount
  await assert.rejects(api.call('print:send', { ...trial, rows: null }, deviceCtx), /试打/)
  await assert.rejects(api.call('print:send', { ...trial, rows: Array.from({ length: 9 }, (_, i) => i) }, deviceCtx), /试打/)
  await assert.rejects(api.call('print:send', { ...trial, printOffset: { x: 21, y: 0 } }, deviceCtx), /偏移/)
  const trialResult = await api.call('print:send', trial, deviceCtx)
  check(trialResult.ok && submitted.length === 1 && pageCount(submitted[0]) === 1 &&
    (submitted[0].match(/class="sheet-content"/g) || []).length === 1 && submitted[0].includes('left: -2mm; top: 1.5mm') &&
    submitted[0].includes('人员8') && submitted[0].includes('人员9') && !submitted[0].includes('preprint.png'),
    '试打只提交当前一张纸，多联整体偏移一次，阻止错误范围和非法偏移')
  const trialJob = domain.listJobs()[0]
  assert.deepEqual(trialJob.printOffset, printOffset)
  assert.deepEqual(trialJob.selection, selected.rows)
  check(trialJob.trial && require('../electron/dataset.cjs').getDataset(ds.id).printCount === printCount,
    '试打历史明确标记且不改变名单的打印次数')
  const blank = templates.saveTemplate({ ...over, id: undefined, name: '只有预印纸图案', fields: [] })
  await assert.rejects(api.call('print:send', { ...trial, templateId: blank.id }, deviceCtx), /套打没有可输出的内容/)
  check(submitted.length === 1, '没有名单字段和变量照片时阻止空白套打')

  const { matchesCondition, qrSvg } = require('../electron/variable-fields.cjs')
  const onlyOne = { column: 'name', op: 'eq', value: '人员1' }
  const others = { ...onlyOne, op: 'ne' }
  check(matchesCondition(onlyOne, { name: ' 人员1 ' }) && !matchesCondition(others, { name: '人员1' }) &&
    matchesCondition({ ...onlyOne, op: 'contains', value: '员' }, ds.rows[0]) &&
    matchesCondition({ ...onlyOne, op: 'empty' }, { name: ' ' }) && matchesCondition({ ...onlyOne, op: 'filled' }, { name: 0 }),
    '条件在同一行比较，首尾空白会清理，数字零算有值')
  const conditional = { ...template, id: undefined, fields: [{ ...template.fields[0], when: onlyOne }] }
  const ruleTpl = templates.saveTemplate(conditional)
  const ruleHtml = domain.buildBatchHtml(ds.id, ruleTpl.id, [0, 1])
  check(ruleHtml.html.includes('人员1') && !ruleHtml.html.includes('人员0') && pageCount(ruleHtml.html) === 2,
    '字段条件仅隐藏内容，保留名单页序')
  assert.throws(() => templates.saveTemplate({ ...conditional, fields: [{ ...conditional.fields[0], when: { ...onlyOne, column: 'missing' } }] }), /条件/)
  assert.throws(() => templates.saveTemplate({ ...conditional, fields: [{ ...conditional.fields[0], kind: 'qr', x: 99 }] }), /超出成品/)
  assert.throws(() => qrSvg({}, '文'.repeat(800)), /字节/)
  check(!qrSvg({ qrPrefix: 'prefix' }, '  ') && !qrSvg({}, '<script>').includes('<script>'), '二维码空值留白，SVG 不写入名单原文')

  async function part(tpl, rows, when) {
    return { templateId: tpl.id, recordIds: rows.map(i => ds.recordIds[i]), when,
      preflightFingerprint: (await domain.photoPreflight(ds.id, tpl.id, rows)).fingerprint }
  }
  const bundlePath = path.join(tmp, 'joint.pdf')
  const templateParts = [await part(gridTpl, [0, 2], others), await part(template, [1], onlyOne)]
  const bundle = { ...params, savePath: bundlePath, rows: [0, 1, 2], templateParts }
  const bundleResult = await api.call('print:exportPdf', bundle, { ...ctx, printer: printer() })
  const [last, first] = domain.listJobs()
  check(bundleResult.pages === 2 && bundleResult.covered === 3 && first.templateId === gridTpl.id && last.templateId === template.id &&
    first.selection.join() === '0,2' && last.selection.join() === '1' && first.bundle.id === last.bundle.id &&
    require('../electron/dataset.cjs').getDataset(ds.id).printCount === printCount,
    '同一名单按条件联合，顺序与多联纸张正确，部分输出不改全量状态')
  const previousPdf = fs.readFileSync(bundlePath)
  await assert.rejects(api.call('print:exportPdf', { ...bundle, templateParts: [templateParts[0], templateParts[0]] }, ctx), /联合输出/)
  await assert.rejects(api.call('print:exportPdf', { ...bundle, rows: [0, 1] }, ctx), /范围已变化/)
  await assert.rejects(api.call('print:exportPdf', { ...bundle, templateParts: [templateParts[0], { ...templateParts[1], preflightFingerprint: 'stale' }] }, ctx), /预检/)
  await assert.rejects(api.call('print:exportPdf', bundle, { ...ctx, printer: printer({ failOn: 2 }) }), /injected/)
  await assert.rejects(api.call('print:exportPdf', bundle, { ...ctx, printer: printer(), emit: (_, e) => {
    if (e.phase === 'batch-done') api.call('print:cancel', { jobKey: params.jobKey }, ctx)
  } }), e => e.canceled)
  check(fs.readFileSync(bundlePath).equals(previousPdf) && !fs.readdirSync(tmp).some(f => f.startsWith('.printpress-tmp-')),
    '联合导出拒绝重复模板和过期预检，失败及取消时不覆盖旧文件')
  const splitDir = path.join(tmp, 'split-templates')
  fs.mkdirSync(splitDir)
  const separate = { ...bundle, savePath:undefined, splitByTemplate:true, outputDir:splitDir }
  const runSplit = (p = separate, extra = {}) => api.call('print:exportPdf', p, { ...ctx, printer:printer(), ...extra })
  const existing = path.join(splitDir, '001-多联模板.pdf')
  fs.writeFileSync(existing, 'keep')
  const canceled = await runSplit({ ...separate, outputDir:undefined }, {dialog:{openDirectory:async()=>({canceled:true})}})
  assert.equal(canceled.canceled,true)
  await assert.rejects(runSplit({ ...separate, savePath:bundlePath }), /保存文件夹/)
  await assert.rejects(runSplit({ ...separate, rows:[0,1] }), /范围已变化/)
  await assert.rejects(runSplit(separate, {emit:(_,event)=>{
    if (event.phase === 'template' && event.index === 2) api.call('print:cancel', params, ctx)
  }}), e=>e.canceled)
  const bad = printer()
  const single = bad.exportPdf
  let exported = 0
  bad.exportPdf = async (...args) => {
    if (++exported === 2) throw Error('second file failed')
    return single(...args)
  }
  await assert.rejects(runSplit(separate, {printer:bad}), /second file failed/)
  assert.deepEqual(fs.readdirSync(splitDir),[path.basename(existing)])
  const link = fs.linkSync, copy = fs.copyFileSync
  try {
    fs.linkSync = () => { throw Object.assign(Error('unsupported'), {code:'ENOTSUP'}) }
    fs.copyFileSync = (src,dst,flags) => {
      if (path.dirname(dst)===splitDir && path.basename(dst).startsWith('002-')) throw Error('disk full')
      return copy(src,dst,flags)
    }
    await assert.rejects(runSplit(), /disk full/)
    assert.deepEqual(fs.readdirSync(splitDir),[path.basename(existing)])
    assert.equal(fs.readFileSync(existing,'utf8'),'keep')
  } finally { fs.linkSync = link; fs.copyFileSync = copy }
  const splitResult = await runSplit()
  assert.deepEqual(splitResult.files.map(f=>path.basename(f.path)),['001-多联模板 (2).pdf','002-分批模板.pdf'])
  assert.deepEqual(splitResult.files.map(f=>countPdfPagesFromFile(f.path)),[1,1])
  const [job2,job1] = domain.listJobs()
  check(splitResult.covered===3 && job1.selection.join()==='0,2' && job2.selection.join()==='1' &&
    job1.bundle.id===job2.bundle.id && job1.detail.includes(splitResult.files[0].path) &&
    job2.detail.includes(splitResult.files[1].path) && fs.readFileSync(existing,'utf8')==='keep' &&
    require('../electron/dataset.cjs').getDataset(ds.id).printCount===printCount,
    '按模板分开保留筛选、顺序和逐份归档，不覆盖同名文件，取消和失败不留成品')
  const remainingRows = ds.rows.map((_, i) => i).filter(i => i !== 1)
  await api.call('print:exportPdf', { ...bundle, rows: null, templateParts: [await part(gridTpl, remainingRows, others), templateParts[1]] }, { ...ctx, printer: printer() })
  check(require('../electron/dataset.cjs').getDataset(ds.id).printCount === printCount + 1, '多份条件模板合计覆盖全员时，名单只记一次完整输出')
  const all = ds.rows.map((_, i) => i)
  const many = await runSplit({ ...separate, rows:null,
    templateParts:[await part(template, all), await part(gridTpl, all)] })
  const expected = [all.length, domain.buildBatchHtml(ds.id, gridTpl.id, null).pageCount]
  assert.deepEqual(many.files.map(f=>countPdfPagesFromFile(f.path)), expected)
  check(many.batches > 2 && many.pages === expected[0]+expected[1] && many.covered===all.length &&
    require('../electron/dataset.cjs').getDataset(ds.id).printCount === printCount + 2,
    '250 人跨批分开导出，每模板一份完整 PDF，单页和多联均按各自纸型分页，名单仅计一次')

  let lateCancellation
  const beforePrint = require('../electron/dataset.cjs').getDataset(ds.id).printCount
  const complete = await api.call('print:send', params, { ...ctx, emit: (_, event) => {
    if (event.phase === 'submit-done' && event.index === event.batches) {
      lateCancellation = api.call('print:cancel', { jobKey: params.jobKey }, ctx)
    }
  } })
  check(complete.ok && complete.submitted === 3 && lateCancellation?.ok === false &&
    domain.listJobs()[0].status === 'ok' && require('../electron/dataset.cjs').getDataset(ds.id).printCount === beforePrint + 1,
    '末批已提交时不能取消，全量打印留成功记录并回写一次')

  for (const [error, status] of [['Invalid printer settings', 'failed'], ['Print job canceled', 'canceled']]) {
    const device = { sendToPrinter: async () => ({ ok: false, error }) }
    const single = await api.call('print:send', { ...params, rows: [0] }, { ...ctx, printer: device })
    check(!single.ok && single.canceled === (status === 'canceled') && domain.listJobs()[0].status === status, '单批正确区分设备反馈：' + error)
    let calls = 0
    const twoBatches = { sendToPrinter: async () => ++calls === 1 ? { ok: true } : device.sendToPrinter() }
    await assert.rejects(api.call('print:send', params, { ...ctx, printer: twoBatches }), /已提交/)
    check(domain.listJobs()[0].status === status && calls === 2, '分批正确区分设备反馈并停止后续提交：' + error)
  }

  const datasets = store.loadJson('datasets')
  datasets[0].columns[0].printOn = false
  datasets[0].columns.push({ key: 'code', alias: '编号' })
  store.saveJson('datasets', datasets)
  const imageDir = path.join(tmp, 'images')
  const disabled = { ...params, rows: [0], field1: 'name', field2: 'code', allowIncomplete: true, outputDir: imageDir }
  for (const op of ['print:send', 'print:exportPdf', 'print:exportImages']) {
    await assert.rejects(api.call(op, disabled, ctx), /未激活打印/)
  }
  assert.throws(() => api.call('print:generate', disabled, ctx), /未激活打印/)
  check(sends.sends.length === 4 && fs.readdirSync(imageDir).length === 0, '停用的模板字段拦截打印、PDF、图片与 HTML 输出')
  await productionChecks(ctx)
  console.log(`分批出片：${checks} 项通过`)
}
async function productionChecks(ctx) {
  const data = require('../electron/dataset.cjs'), templates = require('../electron/templates.cjs')
  const { id } = data.createDemoDataset([['编号','组'], ...Array.from({length:12}, (_,i) =>
    ['员工' + i, ['A/B','A:B','  ','未填写'][i] ?? 'A/B'])], '工作证名单', new Set(['编号']))
  const card = { datasetId:id, pageSize:'a4-portrait', layout:{mode:'grid',itemW:90,itemH:60},
    fields:[{ column:'编号', x:30, y:20, fontSize:12 }] }
  const front = templates.saveTemplate({ ...card, name:'工作证正面' })
  const back = templates.saveTemplate({ ...card, name:'工作证背面' })
  const base = { datasetId:id, templateId:front.id, batchRows:3, jobKey:'cards' }
  const pair = { ...base, duplex:{ backTemplateId:back.id, edge:'longEdge' } }
  const toPdf = (p, options) => api.call('print:exportPdf', p, { ...ctx, printer:printer(), ...options })
  const pdf = await toPdf({ ...pair, savePath:path.join(tmp,'cards.pdf') })
  const job = domain.listJobs()[0], html = fs.readFileSync(domain.resolveSnapshot(job.id),'utf8')
  check(pdf.pages===4 && pdf.batches===2 && job.recordCount===12 && job.duplex.backTemplateId===back.id,
    '双面多联按整张纸切批，正反面不拆开且只计一次人数')
  const pages = html.split('<div class="page">').slice(1)
  check(pages.length===4 && pages[0].includes('left:15mm;top:28.5mm;') &&
    pages[1].includes('left:105mm;top:28.5mm;') && pages[3].includes('员工8') &&
    (pages[3].match(/class="cell/g)||[]).length===4, '长边翻页对调列且末纸保留空位')
  const sent = []
  await api.call('print:send', { ...base, rows:[0,1,2,3,4,5,6,7,8], printOffset:{x:-2,y:1},
    duplex:{backTemplateId:back.id,edge:'shortEdge'} }, { ...ctx, printer:{
      sendToPrinter: async (html, options) => { sent.push({html,options}); return {ok:true} },
    } })
  check(sent.length===2 && sent.every(s=>s.options.duplexMode==='shortEdge' && pageCount(s.html)===2) &&
    sent[1].html.includes('left:15mm;top:208.5mm;') && sent[1].html.includes('left: -2mm; top: 1mm;'),
    '短边翻页对调行，尾纸单人位置正确，两批均传递翻页和校准参数')
  const wrong = templates.saveTemplate({ ...card, name:'错尺寸', layout:{mode:'grid',itemW:95,itemH:60} })
  await assert.rejects(toPdf({ ...base, duplex:{backTemplateId:wrong.id,edge:'longEdge'} }), /单格尺寸/)
  await assert.rejects(toPdf({ ...base, duplex:{...pair.duplex,preflightFingerprint:'stale'} }), /已变化/)
  await assert.rejects(toPdf({ ...pair, groupBy:'组' }), /双面/)
  const folder = path.join(tmp,'groups')
  fs.mkdirSync(folder)
  const split = { ...base, groupBy:'组', outputDir:folder }
  const result = await toPdf(split)
  check(result.groupCount===4 && result.pages===5 && fs.readdirSync(result.path).sort().join()===
    '001-A_B.pdf,002-A_B.pdf,003-未填写.pdf,004-未填写.pdf', '非法字符清理、空值和同名组均不互相覆盖')
  check(countPdfPagesFromFile(path.join(result.path,'001-A_B.pdf'))===2 && domain.listJobs()[0].groupBy==='组' &&
    pageCount(fs.readFileSync(domain.resolveSnapshot(result.jobId),'utf8'))===5, '分组多联重起一页且历史快照保留该分页')
  await assert.rejects(toPdf(split,{printer:printer({failOn:2})}),/injected/)
  await assert.rejects(toPdf(split,{emit:(_,e)=>{ if (e.phase==='group' && e.index===2) api.call('print:cancel',base,ctx) }}),e=>e.canceled)
  await assert.rejects(toPdf({ ...split,groupBy:'不存在' }), /分组列/)
  check(fs.readdirSync(folder).length===1 && data.getDataset(id).printCount===2,
    '分组失败和取消均清理临时成品，保留上次输出且不计数')
}
run().catch(err => { console.error(err); process.exitCode = 1 }).finally(() => rmDeep(tmp))
