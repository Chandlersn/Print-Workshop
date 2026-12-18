'use strict'
const path = require('node:path')
const { Worker } = require('node:worker_threads')

// 每个线程同一时间只处理一项核对。限制并发读取大型名单的副本数，
// 空闲时释放工作线程中的缓存，命令行无须等待空闲定时器。
function createReadQueue({ limit = 2, idleMs = 15000,
  spawn = () => new Worker(path.join(__dirname, 'read-worker.cjs'), { workerData:{ readOnly:true } }),
} = {}) {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError('后台线程数须为正整数')
  const workers = new Set(), waiting = []
  function drop(slot, error) {
    if (!workers.delete(slot)) return
    clearTimeout(slot.timer)
    slot.job?.reject(error)
    slot.job = null
    slot.worker.terminate().catch(() => {})
    drain()
  }
  function start() {
    const worker = spawn()
    const slot = { worker, job:null, timer:null }
    workers.add(slot)
    worker.on('message', result => {
      if (!slot.job) return
      const job = slot.job
      slot.job = null
      if (result.error) job.reject(Object.assign(Error(result.error), { maintenance:result.maintenance }))
      else job.resolve(result.value)
      worker.unref()
      slot.timer = setTimeout(() => drop(slot), idleMs)
      slot.timer.unref()
      drain()
    })
    worker.once('error', error => drop(slot, error))
    worker.once('exit', () => drop(slot, Error('后台核对中断，请重试')))
    return slot
  }
  function drain() {
    while (waiting.length) {
      let slot = [...workers].find(w => !w.job)
      if (!slot && workers.size >= limit) return
      const job = waiting.shift()
      try {
        slot ||= start()
        clearTimeout(slot.timer)
        slot.job = job
        slot.worker.ref()
        slot.worker.postMessage(job.request)
      } catch (error) {
        if (slot) drop(slot, error)
        else job.reject(error)
      }
    }
  }
  function run(operation, options) {
    return new Promise((resolve, reject) => {
      waiting.push({ request:{ operation, options }, resolve, reject })
      drain()
    })
  }
  return { run }
}
module.exports = { createReadQueue }
