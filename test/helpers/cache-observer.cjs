'use strict'
// Record the actual reads used by the About dialog. A second cacheInfo() call
// can include newly generated Chromium caches, even a few milliseconds later.
const fs = require('node:fs')
const path = require('node:path')
const cache = require('../../electron/cache.cjs')
const read = cache.cacheInfo
const snapshots = process.env.PRINTPRESS_TEST_CACHE_LOG
if (!snapshots || !process.env.PRINTPRESS_DATA_DIR) throw Error('Expected an isolated desktop test')
cache.cacheInfo = dir => {
  const result = read(dir)
  fs.appendFileSync(snapshots, JSON.stringify({ size:result.size, pending:result.pending }) + '\n')
  return result
}
require(path.resolve(__dirname,'../../electron/main.cjs'))
