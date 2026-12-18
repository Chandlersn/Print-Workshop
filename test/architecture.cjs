'use strict'
// 不启动真实打印机，只使用临时工作区验证进程边界、取消、故障恢复和旧索引。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const { setTimeout: delay } = require('node:timers/promises')
const { rmDeep } = require('./helpers/rm.cjs')
const tmp = process.env.PRINTPRESS_DATA_DIR = fs.mkdtempSync(path.join(__dirname, '.tmp-architecture-'))
delete process.env.PRINTPRESS_ASSET_DIR
const { createReadQueue } = require('../electron/read-queue.cjs')
const { createHistoryLists } = require('../electron/history-lists.cjs')
const history = require('../electron/print-history.cjs')
const tasks = require('../electron/print-tasks.cjs')
const store = require('../electron/store.cjs')
const { resolveReprintScope } = require('../src/lib/print-scope.cjs')
const { runRead } = require('../electron/background-read.cjs')

function lifecycle() {
  assert.ok(!require.cache[require.resolve('../electron/print.cjs')], '加载历史不应启动排版模块')
  const events = []
  const first = tasks.start('pdf-1', (name, event) => events.push([name, event.jobKey]))
  assert.throws(() => tasks.start('pdf-1'), /正在执行/)
  first.onProgress({ phase:'batch-start', jobKey:'other' })
  assert.deepEqual(events, [['print:progress', 'pdf-1']])
  assert.ok(tasks.cancel('pdf-1').ok && first.task.canceled)
  first.finish()
  const next = tasks.start('pdf-1', () => { throw Error('窗口已关闭') })
  first.onProgress({ phase:'single' })
  first.finish()
  assert.equal(events.length, 1)
  assert.equal(tasks.size, 1)
  next.onProgress({ phase:'submit-start', index:1, batches:2 })
  assert.equal(next.task.cancelable, true)
  next.onProgress({ phase:'submit-start', index:2, batches:2 })
  assert.equal(tasks.cancel('pdf-1').ok, false)
  next.finish()
  assert.equal(tasks.cancel('pdf-1').ok, false)
  for (const phase of ['publish', 'single']) {
    const task = tasks.start()
    task.onProgress({ phase })
    assert.equal(tasks.cancel(task.jobKey).ok, false)
    task.finish()
  }
  assert.equal(tasks.size, 0)
  console.log('PASS 独立加载历史，跨出口进度、重复任务、最后一批与迟到事件')
}

async function queueRecovery() {
  const workers = [], posted = []
  class FakeWorker extends EventEmitter {
    ref() {}
    unref() {}
    postMessage({operation}) { posted.push(operation) }
    async terminate() { this.stopped = true }
  }
  assert.throws(() => createReadQueue({limit:0}), RangeError)
  const queue = createReadQueue({ idleMs:15, spawn() {
    const worker = new FakeWorker()
    workers.push(worker)
    return worker
  } })
  const complete = Promise.allSettled(['a','b','c','d','e'].map(name => queue.run(name)))
  assert.deepEqual(posted, ['a','b'])
  workers[0].emit('message', {value:'A'})
  assert.equal(workers.length, 2)
  workers[1].emit('error', Error('崩溃'))
  workers[1].emit('exit', 1)
  workers[1].emit('message', {value:'迟到'})
  workers[0].emit('message', {error:'核对失败'})
  assert.deepEqual(posted, ['a','b','c','d','e'])
  workers[2].emit('message', {value:'D'})
  workers[0].emit('message', {value:'E'})
  assert.deepEqual((await complete).map(item => item.reason?.message || item.value), ['A','崩溃','核对失败','D','E'])
  await delay(40)
  assert.ok(workers.every(worker => worker.stopped))
  await assert.rejects(runRead('deleteJobs', {ids:['x']}), /无法识别/)
  console.log('PASS 后台并发上限、复用、任务顺序、异常替补、空闲释放与操作白名单')
}

async function invalidation() {
  let version = 'before', reads = 0, resolve
  const list = createHistoryLists(() => {
    reads++
    if (reads === 1) return new Promise(done => { resolve = done })
    if (reads === 3) return Promise.reject(Error('读取中断'))
    return { compact:[{version}], summary:[version] }
  }, () => version)
  const pending = Promise.all([list(false),list(true)])
  assert.equal(reads, 1)
  version = 'after'
  resolve({ compact:['过期'], summary:['过期'] })
  const [compact, summary] = await pending
  assert.equal(reads, 2)
  compact[0].version = '外部修改'
  assert.deepEqual(await list(false), [{version:'after'}])
  assert.deepEqual(summary, ['after'])
  version = 'latest'
  await assert.rejects(list(false), /中断/)
  assert.deepEqual(await list(true), ['latest'])
  console.log('PASS 同时刷新只读一次，过期结果失效，返回副本隔离，失败可重试')
}

async function integration() {
  const api = require('../electron/api.cjs')
  const compact = () => api.call('job:list', {compact:true})
  const legacy = {id:'job_old1', datasetId:'ds', status:'ok', recordCount:2, partial:true,
    selection:[0,2], selectionIds:['p1','p3'], mode:'pdf', templateId:'card'}
  store.saveJson('print-jobs', [legacy])
  const [jobs, summary] = await Promise.all([compact(),api.call('job:list',{summaryOnly:true})])
  assert.equal(summary[0].partialRows, 2)
  assert.equal(jobs[0].selectionLength, 2)
  assert.equal(jobs[0].hasSelectionIds, true)
  assert.ok(!('selection' in jobs[0]) && !('selectionIds' in jobs[0]))
  assert.deepEqual(api.call('job:list',{}), [legacy])
  const selectionIds = await api.call('job:historyScope', {id:legacy.id,allowLegacy:true})
  const old = {...jobs[0],selectionIds}
  assert.deepEqual(resolveReprintScope(old, ['p3','p1','p2']).rows, [0,1])
  assert.ok(resolveReprintScope({...old,selectionLength:1}, ['p3','p1']).reason)
  store.saveJson('print-jobs', [{...legacy,id:'job_old2'}])
  assert.equal((await compact())[0].id,'job_old2')
  const file = path.join(tmp,'print-jobs.json')
  fs.writeFileSync(file, 'not-json')
  const isolated = createReadQueue({limit:1,idleMs:20})
  await assert.rejects(isolated.run('historyLists'), err => err.maintenance?.type === 'recover')
  assert.equal(fs.readFileSync(file,'utf8'),'not-json')
  assert.equal((await compact())[0].id, legacy.id)
  assert.equal(fs.readdirSync(tmp).filter(name => name.startsWith('print-jobs.json.corrupt-')).length, 1)
  store.saveJson('datasets', [{id:'ds',columns:[],rows:[{name:'张三'}]}])
  store.saveJson('templates', [{id:'card', datasetId:'ds'}])
  const smart = () => api.call('job:historyScope', {datasetId:'ds', templateId:'card', smart:true, mode:'pdf'})
  const result = await smart()
  assert.deepEqual(result.missing,store.loadJson('datasets')[0].recordIds)
  assert.deepEqual((await smart()).missing, result.missing)
  console.log('PASS 列表精简、旧任务重打、等长更新，后台拒绝覆写坏文件，持锁恢复与旧名单迁移')

  const a = history.createJob({snapshotHtml:'A', templateName:'a'})
  const b = history.createJob({snapshotHtml:'B', templateName:'b'})
  const locked = path.dirname(history.resolveSnapshot(b.id))
  const bad = {...legacy, id:'job_invalid', snapshot:a.snapshot}
  store.saveJson('print-jobs', [bad, ...history.listJobs()])
  const ids = [a.id,a.id,b.id,bad.id,'job_missing']
  const remove = () => api.call('job:deleteBatch',{ids},{allowWrite:true})
  assert.throws(() => api.call('job:deleteBatch',{ids}))
  assert.throws(() => history.deleteJobs([]))
  const rename = fs.renameSync, rm = fs.rmSync
  try {
    fs.renameSync = (from,to) => {
      if (to === file) throw Object.assign(Error('磁盘已满'),{code:'ENOSPC'})
      return rename(from,to)
    }
    assert.throws(remove,/写入失败/)
    assert.equal(fs.readFileSync(history.resolveSnapshot(a.id),'utf8'),'A')
    fs.renameSync = rename
    fs.rmSync = (dir,options) => {
      if (dir === locked) throw Error('文件被占用')
      return rm(dir,options)
    }
    const r = remove()
    assert.equal(r.deleted,1)
    assert.deepEqual(new Set(r.failed.map(item => item.id)), new Set([b.id,bad.id,'job_missing']))
    assert.equal(r.backupUpdated,true)
    assert.deepEqual((await compact()).map(row => row.id), [bad.id,b.id,legacy.id])
    assert.equal(fs.existsSync(path.join(tmp,a.snapshot)), false)
    assert.equal(fs.readFileSync(history.resolveSnapshot(b.id),'utf8'),'B')
    assert.deepEqual(JSON.parse(fs.readFileSync(file+'.bak','utf8')),history.listJobs())
  } finally { fs.rmSync = rm; fs.renameSync = rename }
  assert.equal(history.deleteJobs([b.id]).deleted, 1)
  console.log('PASS 批量删除权限、重复项、路径归属、索引写入失败、文件占用隔离与恢复副本同步')
}

async function test() {
  lifecycle()
  await queueRecovery()
  await invalidation()
  await integration()
}
test().catch(err => { console.error(err); process.exitCode = 1 }).finally(() => rmDeep(tmp))
