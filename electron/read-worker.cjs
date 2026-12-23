'use strict'
const { parentPort } = require('node:worker_threads')

// 内部只读任务白名单。整库审计、出片、备份等带独立进度或取消操作的任务使用专用通道。
const readers = new Map([
  ['historyLists', () => require('./print-history.cjs').readLists()],
  ['historyScope', p => require('./reprint.cjs').historyScope(p.id, p.changesOnly, p.allowLegacy, p.withDetails)],
  ['reprintCandidates', p => require('./reprint.cjs').reprintCandidates(p)],
  ['projectReview', p => require('./project-review.cjs').reviewProject(p.id)],
  ['trashReminder', p => require('./asset-reminder.cjs').report(p)],
  ['verifyTrash', p => require('./asset-trash.cjs').verify(p.ids, p.fingerprints)],
  ['usage', p => require('./asset-library.cjs').resourceUsage(p)],
  ['orphans', p => require('./asset-library.cjs').scanOrphans(p)],
  ['verify', p => require('./asset-cleanup.cjs').verify(p.hashes, p.fingerprints)],
])
parentPort.on('message', async ({operation, options}) => {
  try {
    const read = readers.get(operation)
    if (!read) throw Error('无法识别的后台核对任务')
    parentPort.postMessage({ value:await read(options) })
  } catch (error) {
    parentPort.postMessage({ error:error.message || '后台核对失败', maintenance:error.maintenance })
  }
})
