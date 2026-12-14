/** I-56 出片期间输入变化、文件冲突、写入中断及取消。所有故障都注入临时目录。 */
const assert = require('assert/strict')
const fs = require('fs')
const path = require('path')
const { rmDeep } = require('./helpers/rm.cjs')
const { buildPdf } = require('./helpers/pdf-fixture.cjs')
const tmp = fs.mkdtempSync(path.join(__dirname, '.tmp-print-integrity-'))
process.env.PRINTPRESS_DATA_DIR = path.join(tmp, 'data')
delete process.env.PRINTPRESS_ASSET_DIR
const api = require('../electron/api.cjs')
const domain = require('../electron/print.cjs')
const dataset = require('../electron/dataset.cjs')
const store = require('../electron/store.cjs')
const png = fs.readFileSync(path.join(__dirname, 'fixtures', 'tiny.png'))
const savePath = path.join(tmp, 'old.pdf')
const outputDir = path.join(tmp, 'images')
const jobKey = 'integrity'
const params = { datasetId: 'ds_people', templateId: 'tpl_people', jobKey }
const pdf = { ...params, savePath }
const images = { ...params, outputDir, field1: 'code', field2: 'name' }
const getCount = () => dataset.getDataset(params.datasetId).printCount
const latest = () => domain.listJobs()[0]
const cancel = () => api.call('print:cancel', { jobKey }).ok
const run = (operation, args, printer, ctx) =>
  api.call('print:' + operation, args, { printer, allowWrite: true, ...ctx })

function seed() {
  store.saveJson('datasets', [{
    id: params.datasetId, name: '名单', columns: [{ key: 'name', printOn: true }, { key: 'code' }],
    rows: ['甲', '甲', '乙'].map(name => ({ name, code: '01' })), recordIds: ['row_a', 'row_b', 'row_c'],
  }])
  store.saveJson('templates', [{
    id: params.templateId, datasetId: params.datasetId, name: '证书', pageSize: 'a4-portrait',
    fields: [{ column: 'name', x: 50, y: 30, fontSize: 12 }],
  }])
}
function change() { dataset.updateCell(params.datasetId, 0, 'name', '已修改') }

async function verifyPdf() {
  fs.writeFileSync(savePath, 'keep')
  for (const phase of ['preflight', 'dialog', 'single', 'pages', 'last-batch']) {
    seed()
    const original = domain.warmBatchBakes
    if (phase === 'preflight') domain.warmBatchBakes = async () => change()
    const printer = {
      async exportPdf(html, temp) {
        if (phase === 'single') change()
        fs.writeFileSync(temp, buildPdf({ tag: 'one', pages: phase === 'pages' ? 2 : 3 }))
        return { path: temp }
      },
      async printToPdfBuffer(html) {
        if (html.includes('乙')) change()
        return buildPdf({ tag: 'batch', pages: (html.match(/class="page"/g) || []).length })
      },
    }
    const dialog = { saveFile: async () => { change(); return { filePath: savePath } } }
    const options = phase === 'dialog' ? params : { ...pdf, batchRows: phase === 'last-batch' ? 2 : 100 }
    try {
      await assert.rejects(run('exportPdf', options, printer, { dialog }), phase === 'pages' ? /页数不符/ : /发生变化/)
    } finally { domain.warmBatchBakes = original }
    assert.equal(fs.readFileSync(savePath, 'utf8'), 'keep')
    assert.equal(getCount(), 0)
    assert.equal(cancel(), false)
    assert.equal(fs.readdirSync(tmp).some(file => file.startsWith('.printpress-')), false)
  }
  console.log('  ok - PDF 预检、对话框、单批、末批及页数异常均保留旧成品')
  seed()
  const preview = api.call('print:generate', { ...params, previewOnly: true, previewPage: 2 })
  assert.ok(preview.html.includes('乙') && !('snapshotHtml' in preview))
  assert.ok(api.call('print:generate', params).snapshotHtml.includes('window.print()'))
  const original = domain.buildBatchHtml
  let builds = 0
  domain.buildBatchHtml = (...args) => { builds++; return original(...args) }
  try {
    const seen = []
    const result = await run('send', { ...params, batchRows: 1 }, {
      sendToPrinter: async html => { seen.push(html.includes('乙') ? '乙' : '甲'); return { ok: true } },
    })
    assert.deepEqual(seen, ['甲', '甲', '乙'])
    assert.equal(builds, 1)
    assert.ok(result.ok && getCount() === 1)
  } finally { domain.buildBatchHtml = original }
  console.log('  ok - 界面预览省略快照，默认 API 保留快照，分三批只准备一次排版')
}

async function verifyPrint() {
  seed()
  const printer = { sendToPrinter: async () => { change(); return { ok: true } } }
  const sent = await run('send', params, printer)
  assert.ok(sent.ok && sent.recordWarning.includes('已发送'))
  assert.ok(getCount() === 0 && latest().status === 'ok')
  seed()
  await assert.rejects(run('send', { ...params, batchRows: 1 }, printer), /发生变化.*前 1 批已提交/)
  assert.equal(latest().status, 'failed')
  assert.equal(getCount(), 0)
  seed()
  const empty = store.loadJson('datasets')
  empty[0].rows = []
  store.saveJson('datasets', empty)
  await assert.rejects(run('send', params, printer), /没有可出片/)
  console.log('  ok - 末批直打后不误标新名单，前批送出后如实报告，空名单不会发往打印机')
}

async function verifyImages() {
  seed()
  let closed = 0
  const writer = {
    createImageSession: () => ({ close: () => { closed++ } }),
    exportPng: async (_html, temp) => {
      fs.writeFileSync(temp, png)
      return { path: temp, bytes: png.length }
    },
  }
  const interrupted = await run('exportImages', images, writer, {
    emit: (_, event) => { if (event.phase === 'image-done') cancel() },
  })
  assert.ok(interrupted.canceled && interrupted.count === 1 && closed === 1 && !cancel())
  assert.ok(latest().completedCount === 1 && latest().status === 'canceled' && getCount() === 0)
  const existing = interrupted.files[0]
  fs.writeFileSync(existing, 'keep')
  let late
  const result = await run('exportImages', images, writer, {
    emit: (_, event) => { if (event.index === event.total) late = cancel() },
  })
  assert.ok(late === false && !result.canceled && closed === 2 && getCount() === 1)
  assert.deepEqual(result.files.map(file => path.basename(file)), ['01_甲 (2).png', '01_甲 (3).png', '01_乙.png'])
  assert.equal(fs.readFileSync(existing, 'utf8'), 'keep')
  const entries = fs.readdirSync(outputDir)
  for (const fail of [true, false]) {
    await assert.rejects(run('exportImages', images, {
      exportPng: async (_html, target) => {
        fs.writeFileSync(target, png.subarray(0, 32))
        if (fail) throw new Error('写入中断')
        return { path: target }
      },
    }), fail ? /写入中断/ : /未成功写入/)
    assert.deepEqual(fs.readdirSync(outputDir), entries)
    assert.ok(!cancel() && latest().completedCount === 0 && getCount() === 1)
  }
  console.log('  ok - 取消保留已完成文件，结束后拒绝取消，重名顺延，残缺图片不发布')
}

async function verifyTaskOverlap() {
  seed()
  const audit = require('../electron/asset-audit.cjs')
  const inspect = audit.inspect
  const cleanup = () => api.call('asset:purgeOrphans', { hashes:[] }, { allowWrite:true })
  const ctx = { dialog:{ saveFile:async () => {
    await assert.rejects(cleanup(), /正在出片/)
    assert.throws(() => api.call('photo:delete', {}, { allowWrite:true }), /正在打印/)
    return { canceled:true }
  } } }
  const original = domain.warmBatchBakes
  let checked = false
  domain.warmBatchBakes = async () => {
    await assert.rejects(cleanup(), /正在出片/)
    checked = true
  }
  try {
    assert.equal((await run('exportPdf', params, {}, ctx)).canceled, true)
    assert.ok(checked)
    let stop
    audit.inspect = () => new Promise((resolve, reject) => { stop = reject })
    const pending = cleanup()
    assert.throws(() => run('exportPdf', pdf, {}), /正在清理原件/)
    stop(new Error('模拟校验失败'))
    await assert.rejects(pending, /模拟校验失败/)
    assert.equal((await run('exportPdf', params, {}, ctx)).canceled, true)
  } finally {
    domain.warmBatchBakes = original
    audit.inspect = inspect
  }
  console.log('  ok - 预检与选择路径期间保护素材，清理失败释放任务')
}

async function main() {
  const lock = require('../electron/data-lock.cjs')
  lock.acquireForHost()
  try { await verifyTaskOverlap() } finally { lock.release() }
  await verifyPdf()
  await verifyPrint()
  await verifyImages()
}
main().catch(error => { console.error(error); process.exitCode = 1 }).finally(() => rmDeep(tmp))
