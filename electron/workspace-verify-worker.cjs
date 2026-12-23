'use strict'
// Worker env points exclusively at the staged copy. Do not use loadJson here:
// opening a damaged index through the normal store can repair or rename it.
const fs = require('node:fs')
const path = require('node:path')
const { workerData, parentPort } = require('node:worker_threads')
const { collectReferences } = require('./asset-audit-references.cjs')
const { effectiveSource } = require('./asset-library.cjs')
const { assetInfo } = require('./designs.cjs')
const { originalAbsent } = require('./asset-maintenance.cjs')
const { archiveDirectoryForJob, readHistoryRows } = require('./print-history.cjs')

const files = workerData.files
async function verifyArchive(job) {
  if (!job.snapshot && !job.scopeDigest && !job.assetsDigest) return // Canceled jobs have no archive.
  const dir = archiveDirectoryForJob(job)
  if (!dir || !files.has(job.snapshot)) throw Error('缺少历史归档 ' + job.id)
  const prefix = path.posix.dirname(job.snapshot) + '/'
  if (job.assetsDigest && files.get(prefix + 'assets.json') !== job.assetsDigest) throw Error('历史素材清单校验失败 ' + job.id)
  if (job.scopeDigest) {
    try {
      if (files.get(prefix + 'scope.json') !== job.scopeDigest) throw Error('摘要不匹配')
      readHistoryRows(job)
    } catch { throw Error('历史人员范围校验失败 ' + job.id) }
  }

  // Check the relative URLs produced by archivePhotos, never render HTML or
  // resolve a URL as a filesystem path. Retain a boundary fragment for large jobs.
  let tail = ''
  for await (const chunk of fs.createReadStream(path.join(dir, 'snapshot.html'), { encoding: 'utf8' })) {
    const html = tail + chunk
    for (const hit of html.matchAll(/\bsrc\s*=\s*["'](?:\.\/)?(photos\/[^"']{0,100}|pp:\/\/media\/[^"']{0,100})["']/gi)) {
      const name = hit[1]
      const hash = /^photos\/([a-f0-9]{64})\.(?:png|jpe?g)$/.exec(name)?.[1]
      if (!hash || files.get(prefix + name) !== hash) throw Error('历史归档照片缺失或损坏 ' + job.id)
    }
    tail = html.slice(-160)
  }
}

async function verify() {
  const { refs, issues, datasets, templates, printJobs } = collectReferences({
    audit: true,
    includeCache: false, // Cache-only misses can be regenerated.
    includeLibrary: entry => effectiveSource(entry) !== 'ephemeral',
  })
  if (issues.length) throw Error(issues[0].area + ' · ' + issues[0].reason)
  // 旧版备份没有项目。名单或模板删除后，允许保留原任务供恢复后重新关联。
  if (files.has('projects.json')) {
    try {
      const raw = fs.readFileSync(path.join(process.env.PRINTPRESS_DATA_DIR, 'projects.json'), 'utf8')
      require('./projects.cjs').validateProjectIndex(JSON.parse(raw))
    } catch (error) { throw Error('项目清单无法读取或格式不完整', { cause:error }) }
  }
  for (const { rows, recordIds } of datasets) {
    if (!Array.isArray(rows) || (recordIds !== undefined && (!Array.isArray(recordIds) ||
        recordIds.length !== rows.length || recordIds.some(id => typeof id !== 'string' || !id) ||
        new Set(recordIds).size !== rows.length))) throw Error('名单记录身份不完整')
  }
  for (const { name, background } of templates) {
    if (typeof background === 'string' && background.startsWith('print-bg/') && !files.has(background))
      throw Error('缺少旧版模板底图 ' + (name || background))
  }
  const total = refs.size + printJobs.length
  let count = 0, last = 0
  function report() {
    const now = Date.now()
    if (count === total || now - last >= 100) {
      parentPort.postMessage({ count, total })
      last = now
    }
  }
  report()
  const missing = []
  for (const [id, consumers] of refs) {
    try { assetInfo(id) }
    catch (error) {
      // Only an entirely absent pair can be listed as pre-existing loss. A
      // mismatched image, partial pair or unreadable pool still fails closed.
      const required = consumers[0]
      if (!originalAbsent(id)) {
        const name = required.name && required.name !== id ? '「' + required.name + '」' : ''
        throw Error(required.type + name + '的素材校验失败（' + id.slice(6, 18) + '）' + error.message)
      }
      missing.push({ id, sources: [...new Set(consumers.map(item => item.type))].sort() })
    }
    count++
    report()
  }
  for (const job of printJobs) {
    await verifyArchive(job)
    count++
    report()
  }
  return missing.sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

verify().then(missing => parentPort.postMessage({ ok: true, missing }), err => parentPort.postMessage({ error: err.message }))
