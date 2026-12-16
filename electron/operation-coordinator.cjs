'use strict'
// Process-local work is coordinated separately from the on-disk lock. An output
// owns its inputs from the moment preflight starts, including open dialogs.
const outputs = new Set(['print:exportImages', 'print:resumeImages', 'print:exportPdf', 'print:send'])
let writes = 0, printing = 0, cleaning = false, exclusive = null

function photosBusy() {
  return require('./photo-library.cjs').isImporting() || require('./photo-processing.cjs').isProcessing()
}

function enterWrite(name, acquire) {
  if (exclusive) throw Error('正在备份或恢复，请稍后再保存')
  const output = outputs.has(name)
  if (cleaning && output) throw Error('正在清理原件，请等待完成后再出片')
  const unlock = acquire()
  writes++
  if (output) printing++
  let released = false
  return () => {
    if (released) return
    released = true
    writes--
    if (output) printing--
    unlock()
  }
}

// The calling operation itself accounts for one write. An exclusive operation
// also excludes the photo queues which can outlive their initiating IPC calls.
async function runWorkspace(action, ctx) {
  if (writes !== 1 || exclusive || cleaning || printing || photosBusy())
    throw Error('存在进行中的写入、照片或出片任务，请完成后再操作')
  exclusive = new AbortController()
  try {
    return await require('./workspace-service.cjs').workspace(action, ctx, exclusive.signal)
  } finally { exclusive = null }
}

function cancelWorkspace() {
  exclusive?.abort()
  return true
}

function assertCleanupIdle(action = '清理原件') {
  if (printing || photosBusy()) throw Error('正在出片、导入或处理照片，请等待完成后再' + action)
}

async function cleanOriginals(verify, commit) {
  if (cleaning) throw Error('原件清理正在进行中')
  assertCleanupIdle()
  cleaning = true
  try {
    const verified = await verify()
    assertCleanupIdle()
    return commit(verified)
  } finally { cleaning = false }
}

module.exports = { enterWrite, runWorkspace, cancelWorkspace, cleanOriginals, assertCleanupIdle, get printing() { return printing > 0 } }
