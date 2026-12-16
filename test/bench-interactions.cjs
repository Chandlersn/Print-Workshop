// Synthetic workspace. Keep the disk and IPC-facing data formats identical to the desktop app.
'use strict'
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { rmDeep } = require('./helpers/rm.cjs')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-interactions-'))
process.env.PRINTPRESS_DATA_DIR = root
delete process.env.PRINTPRESS_ASSET_DIR
const { saveJson } = require('../electron/store.cjs')
const dataset = require('../electron/dataset.cjs')
const photos = require('../electron/photo-library.cjs')
const designs = require('../electron/designs.cjs')
const print = require('../electron/print.cjs')
const { toUserMessage } = require('../electron/user-error.cjs')

async function measure(name, run, count = 5) {
  await run()
  const times = []
  for (let i = 0; i < count; i++) {
    const start = performance.now()
    await run()
    times.push(performance.now() - start)
  }
  times.sort((a, b) => a - b)
  console.log(name, 'median ms', times[Math.floor(count / 2)].toFixed(3))
}

async function main() {
  const id = 'ds_bench'
  const columns = ['name', 'photo', 'code', 'dept', 'address'].map(key => ({ key, alias:key, printOn:true }))
  const rows = Array.from({ length:10000 }, (_, i) => ({
    name:'参会人' + i, photo:'photo' + (i % 1000), code:String(i), dept:'第' + i % 10 + '组', address:'会议中心三层报告厅',
  }))
  saveJson('datasets', [{ id, name:'基准名单', columns, rows, recordIds:rows.map((_, i) => 'row_' + i), photoMatchColumn:'photo' }])
  const template = require('../electron/templates.cjs').saveTemplate({
    datasetId:id, name:'基准模板', pageSize:{ id:'custom', w:90, h:60 }, fields:[{ column:'name', x:10, y:10, fontSize:16 }],
  })
  console.log(process.version, 'rows', rows.length)
  await measure('list', () => assert.equal(dataset.listDatasets()[0].rowCount, rows.length))
  await measure('fields', () => assert.equal(dataset.fieldCatalog(id).length, columns.length))
  await measure('page', () => assert.equal(print.buildBatchHtml(id, template.id, null, {
    previewOnly:true, previewPage:999, outputDpi:300, encodeDerivatives:false,
  }).html.includes('参会人999'), true))
  let edit = 0
  await measure('edit', () => assert.equal(dataset.updateCell(id, 1, 'name', '姓名' + ++edit).ok, true))
  const text = '导入失败' + ' '.repeat(10000) + '内容有误'
  await measure('long-error', () => assert.equal(toUserMessage(text), '导入失败 内容有误'), 3)

  // A shared original isolates the cost of resolving each filename and thumbnail.
  const asset = designs.importImageBuffer(fs.readFileSync(path.join(__dirname, 'fixtures/tiny.png')), 'sample.png', 'photo')
  const files = Array.from({ length:1000 }, (_, i) => ({ name:'photo' + i + '.png', assetId:asset.id }))
  saveJson('photo-bindings', [{ datasetId:id, column:'photo', files }])
  saveJson('asset-library', files.map((_, i) => ({
    assetId:i ? 'asset_' + i.toString(16).padStart(64,'0') : asset.id, displayName:'照片' + i,
    roles:['photo'], thumbFile:'design-thumbnails/' + i + '.png',
  })))
  const indexes = files.map((_, i) => i)
  const ds = dataset.getDataset(id)
  await measure('preflight 1000 rows sharing a photo', async () => {
    assert.equal((await photos.preflightRows(ds, indexes)).counts.matched, indexes.length)
  }, 3)
  await measure('report 1000 names / 1000 library entries', async () => {
    const report = await photos.report({ datasetId:id, rows:indexes })
    assert.equal(report.counts.matched, indexes.length)
    assert.equal(report.files.at(-1).thumbFile, 'design-thumbnails/0.png')
  }, 3)
}
main().catch(error => { console.error(error); process.exitCode = 1 }).finally(() => rmDeep(root))
