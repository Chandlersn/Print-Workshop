const path = require('path')
const fs = require('fs')
const { Worker } = require('worker_threads')
let worker = null, state = { phase: 'idle', report: null }
let scannedAt
// Reuse a completed report until a relevant index or pool changes. No idle
// polling, and no new full-file hash scan on each asset library visit.
function revision() {
  const storage = require('./asset-storage.cjs')
  const files = ['datasets', 'templates', 'designs', 'record-designs', 'print-jobs', 'asset-library',
    'photo-bindings', 'photo-overrides', 'photo-processing', 'photo-processing-singles',
    'photo-processing-cache', 'photo-processing-jobs'].map(name => path.join(process.env.PRINTPRESS_DATA_DIR, name + '.json'))
  files.push(...[storage.MANAGED_POOL, storage.PHOTO_POOL, storage.EPHEMERAL_POOL].map(storage.poolDir))
  return files.map(file => {
    try {
      const stat = fs.lstatSync(file, { bigint: true })
      return [stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join('/')
    } catch (err) { return err.code }
  }).join('|')
}
function status(options = {}) {
  if (state.report && !worker && scannedAt !== revision()) return start(false)
  const maintenance = require('./asset-thumbnail-cleanup.cjs').status()
  if (!state.report) return { ...state, maintenance }
  const { groups, issues, assets, ...summary } = state.report
  const pageFor = (items, input) => {
    const pages = Math.max(1, Math.ceil(items.length / 30))
    const page = Math.min(pages, Number.isSafeInteger(input) && input > 0 ? input : 1)
    return { page, pages, total: items.length, items: items.slice((page - 1) * 30, page * 30) }
  }
  return { phase: state.phase, maintenance, report: { ...summary, groupCount: groups.length, groups: pageFor(groups, options.groupsPage), issueCount: issues.length, issues: pageFor(issues, options.issuesPage), assets: pageFor(assets, options.assetsPage) } }
}
function start(fullCheck = true) {
  if (worker) return status()
  scannedAt = revision()
  state = { phase: 'starting', report: null }
  const current = new Worker(path.join(__dirname, 'asset-audit-worker.cjs'), { workerData: { audit: true, fullCheck } })
  worker = current
  current.on('message', message => {
    if (worker !== current) return
    if (message.phase === 'completed') { state = { phase: 'completed', report: message.report }; worker = null }
    else if (message.phase === 'failed') { state = { phase: 'failed', reason: message.reason, report: null }; worker = null }
    else state = { ...message, report: null }
  })
  current.on('error', () => { if (worker === current) { worker = null; state = { phase: 'failed', reason: '扫描进程异常，请重新尝试', report: null } } })
  current.on('exit', code => { if (worker === current) { worker = null; state = { phase: 'failed', reason: code ? '扫描进程异常退出' : '扫描未完成', report: null } } })
  return status()
}
async function cancel() {
  if (worker) { const current = worker; worker = null; state = { phase: 'canceled', report: null }; await current.terminate() }
  return status()
}
function inspect(operation, options) {
  return new Promise((resolve, reject) => {
    const task = new Worker(path.join(__dirname, 'asset-audit-worker.cjs'), { workerData: { operation, options } })
    task.once('message', message => message.error ? reject(Error(message.error)) : resolve(message.value))
    task.once('error', reject)
    task.once('exit', () => reject(Error('素材检查中断，请重试')))
  })
}
module.exports = { status, start, cancel, inspect }
