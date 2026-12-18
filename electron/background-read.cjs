'use strict'
const queue = require('./read-queue.cjs').createReadQueue()
const operations = require('./operation-coordinator.cjs')
const { acquireForClient } = require('./data-lock.cjs')

// 只有旧库迁移和坏文件恢复需要写入。锁内重读最新文件，丢弃线程中的旧副本。
function maintain(request) {
  const release = operations.enterWrite('store:maintenance', acquireForClient)
  try {
    if (request.type === 'roster') return require('./dataset.cjs').listDatasets()
    if (request.type === 'recover' && /^[a-zA-Z0-9_-]+$/.test(request.name)) {
      return require('./store.cjs').loadJson(request.name, { expect:request.expect })
    }
    throw Error('无法识别的数据维护请求')
  } finally { release() }
}

async function runRead(operation, options) {
  const handled = new Set()
  for (;;) {
    try { return await queue.run(operation, options) }
    catch (error) {
      const request = error.maintenance
      if (!request) throw error
      const key = request.type + '/' + request.name
      if (handled.has(key) || handled.size >= 4) throw error
      handled.add(key)
      maintain(request)
    }
  }
}

module.exports = { runRead }
