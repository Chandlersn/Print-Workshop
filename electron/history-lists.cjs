'use strict'
const { resolveInsideDataDir } = require('./store.cjs')
const { fileVersion } = require('./file-version.cjs')
const { runRead } = require('./background-read.cjs')

// 只缓存精简结果。名单页和打印中心同时读取时共用一个请求。
// 索引被当前进程或命令行替换后，旧任务的结果不能覆盖新版本。
function createHistoryLists(read, version) {
  let snapshot = null
  return async function list(summaryOnly) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const key = version()
      if (!snapshot || !key || snapshot.key !== key) snapshot = { key, pending:read() }
      const current = snapshot
      let result
      try { result = await current.pending }
      catch (error) {
        if (snapshot === current) snapshot = null
        throw error
      }
      if (key === version()) return structuredClone(summaryOnly ? result.summary : result.compact)
    }
    throw Error('打印历史正在更新，请稍后重试')
  }
}

const list = createHistoryLists(() => runRead('historyLists'), () => fileVersion(resolveInsideDataDir('print-jobs.json')))
module.exports = { list, createHistoryLists }
