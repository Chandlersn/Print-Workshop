'use strict'
// 通过 Electron 加载实际测试包中的模块与 worker 路径。隔离工作区，不调用打印机。
const { app } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { rmDeep } = require('./helpers/rm.cjs')
const version = require('../package.json').version
const base = process.argv[2] || path.join(__dirname, '..', 'release', 'test-v' + version, 'win-unpacked')
const archive = path.resolve(base, 'resources', 'app.asar')
const load = moduleName => require(path.join(archive, 'electron', moduleName + '.cjs'))
const tmp = fs.mkdtempSync(path.join(__dirname, '.tmp-packaged-read-'))
app.setPath('userData', path.join(tmp, 'profile'))
process.env.PRINTPRESS_DATA_DIR = path.join(tmp, 'data')
delete process.env.PRINTPRESS_ASSET_DIR
const timer = setTimeout(() => { console.error('读取安装包模块超时'); app.exit(1) }, 30000)

async function test() {
  assert.equal(require(path.join(archive, 'package.json')).version, version)
  const lock = load('data-lock')
  lock.acquireForHost()
  try {
    const { call } = load('api')
    const history = load('print-history')
    const record = history.createJob({ datasetId:'ds_example', templateId:'t', templateName:'测试',
      recordCount:1, totalRows:2, selection:[1], selectionIds:['row2'], partial:true, mode:'pdf',
      snapshotHtml:'<div>示例</div>', historyRows:[['row2', history.rowDigest({ name:'示例' })]] })
    const [compact,summary,ids,usage] = await Promise.all([
      call('job:list', {compact:true}), call('job:list', {summaryOnly:true}),
      call('job:historyScope', {id:record.id}), load('background-read').runRead('trashReminder', {}),
    ])
    assert.equal(compact[0].id,record.id)
    assert.equal(compact[0].selectionLength,1)
    assert.ok(!('selectionIds' in compact[0]))
    assert.equal(summary[0].partialRows,1)
    assert.deepEqual(ids,['row2'])
    assert.ok(usage)
    const result = await call('job:deleteBatch', {ids:[record.id]}, {allowWrite:true})
    assert.equal(result.deleted,1)
    assert.deepEqual(await call('job:list', {compact:true}),[])
    console.log('ASAR_WORKERS_OK',version,'history, summary, scope, trash, batch delete and cache invalidation')
  } finally { lock.release() }
}
app.whenReady().then(test).then(() => {
  clearTimeout(timer)
  rmDeep(process.env.PRINTPRESS_DATA_DIR)
  app.exit(0)
},err => { console.error(err); app.exit(1) })
