'use strict'
const crypto = require('node:crypto')

// 出片使用同一套进度和取消语义。只允许在下一批开始之前停止，已交给
// 打印机的最后一批和即将发布的成品都无法撤回。
const active = new Map()

function start(key, emit) {
  const jobKey = key ? String(key) : 'print_' + crypto.randomUUID()
  if (active.has(jobKey)) throw new Error('同一出片任务正在执行，请等待完成')
  const task = { canceled:false, cancelable:true }
  active.set(jobKey, task)
  function onProgress(event) {
    if (active.get(jobKey) !== task) return
    if (event.phase === 'single' || event.phase === 'publish' ||
        (event.phase === 'submit-start' && event.index === event.batches)) task.cancelable = false
    try { emit('print:progress', { ...event, jobKey }) }
    catch { /* 进度接收端关闭不应打断已提交的任务 */ }
  }
  function finish() {
    if (active.get(jobKey) === task) active.delete(jobKey)
  }
  return { jobKey, task, onProgress, finish }
}

function cancel(key) {
  const task = active.get(String(key))
  if (!task) return { ok:false, reason:'任务不存在或已结束' }
  if (!task.cancelable) return { ok:false, reason:'最后一批已开始提交' }
  task.canceled = true
  return { ok:true }
}

module.exports = { start, cancel, get size() { return active.size } }
