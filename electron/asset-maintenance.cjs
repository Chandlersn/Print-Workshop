'use strict'
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { resolveInsideDataDir, saveJson } = require('./store.cjs')
const storage = require('./asset-storage.cjs')
const pools = [storage.MANAGED_POOL, storage.EPHEMERAL_POOL, storage.PHOTO_POOL]

// Never classify a partial pair, a link or an inaccessible store as absent.
function originalAbsent(id) {
  if (!/^asset_[a-f0-9]{64}$/.test(id)) return false
  for (const pool of pools) {
    const dir = storage.poolDir(pool)
    const stat = fs.lstatSync(dir, { throwIfNoEntry: false })
    if (!stat && !(pool === storage.MANAGED_POOL && process.env.PRINTPRESS_ASSET_DIR)) continue
    if (!stat?.isDirectory()) return false
    for (const ext of ['json','jpg','jpeg','png']) {
      if (fs.lstatSync(path.join(dir, id.slice(6) + '.' + ext), { throwIfNoEntry: false })) return false
    }
  }
  return true
}

function index(name) {
  const file = resolveInsideDataDir(name + '.json')
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return null
  if (!stat.isFile() || stat.nlink !== 1) throw Error('索引类型异常 ' + name)
  const list = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (!Array.isArray(list)) throw Error('索引内容异常 ' + name)
  return list
}

// Dataset deletion commits first. A crash between index writes is retried
// on startup. Do not delete photos, library metadata, or shared cache entries.
function detachDeleted(ids) {
  const datasets = index('datasets')
  if (!datasets) return 0
  const active = new Set()
  for (const ds of datasets) {
    if (!ds || typeof ds.id !== 'string' || !ds.id || active.has(ds.id) || !Array.isArray(ds.rows))
      throw Error('名单索引异常，保留照片关联')
    active.add(ds.id)
  }
  const changes = []
  for (const name of ['photo-bindings', 'photo-overrides', 'photo-processing', 'photo-processing-singles', 'photo-processing-jobs']) {
    const rows = index(name)
    if (!rows) continue
    const keep = rows.filter(row => {
      const key = row?.datasetId
      if (typeof key !== 'string' || !key) throw Error('照片关联异常 ' + name)
      return active.has(key) || (ids ? !ids.has(key) : !/^ds_[a-z0-9]+$/.test(key))
    })
    if (keep.length !== rows.length) changes.push({ name, keep, count: rows.length - keep.length })
  }
  for (const { name, keep } of changes) saveJson(name, keep)
  return changes.reduce((sum, change) => sum + change.count, 0)
}

// A print archive is independent. Use it only as a byte-for-byte recovery
// source, never as a replacement path or a reason to discard an original.
function recoverOriginals() {
  const { refs, issues, printJobs, library } = require('./asset-audit-references.cjs')
    .collectReferences({ audit: true, includeCache: false })
  if (issues.length) throw Error('引用索引异常，跳过自动补回')
  const missing = new Set(refs.keys())
  for (const pool of pools) {
    const dir = storage.poolDir(pool)
    const stat = fs.lstatSync(dir, { throwIfNoEntry: false })
    if (!stat && !(pool === storage.MANAGED_POOL && process.env.PRINTPRESS_ASSET_DIR)) continue
    if (!stat?.isDirectory()) throw Error('素材目录不可读取')
    for (const file of fs.readdirSync(dir)) missing.delete('asset_' + file.split('.')[0])
  }
  const before = missing.size
  if (!before) return 0
  const trash = require('./asset-trash.cjs')
  for (const item of trash.list()) {
    const id = 'asset_' + item.hash
    if (!missing.has(id) || !originalAbsent(id)) continue
    try { trash.copyBack(item.id); missing.delete(id) } catch { /* retain the copy for manual recovery */ }
  }
  const names = new Map(library.map(item => [item.assetId, item.displayName]))
  for (const job of printJobs) {
    if (!missing.size) break
    if (!job.snapshot) continue
    const dir = path.join(require('./print-history.cjs').archiveDirectoryForJob(job), 'photos')
    if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) continue
    for (const file of fs.readdirSync(dir)) {
      const hash = /^([a-f0-9]{64})\.(?:png|jpe?g)$/.exec(file)?.[1]
      const id = 'asset_' + hash
      if (!hash || !missing.has(id)) continue
      const src = path.join(dir, file), stat = fs.lstatSync(src)
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 64 * 1024 * 1024) continue
      const bytes = fs.readFileSync(src)
      if (crypto.createHash('sha256').update(bytes).digest('hex') !== hash || !originalAbsent(id)) continue
      const managed = refs.get(id).some(ref => ['工程','单人底图','模板固定版本','模板底图'].includes(ref.type))
      const designs = require('./designs.cjs')
      designs.importImageBuffer(bytes, names.get(id) || file, managed ? 'managed' : 'photo')
      designs.assetInfo(id)
      missing.delete(id)
    }
  }
  return before - missing.size
}

module.exports = { originalAbsent, detachDeleted, recoverOriginals }
