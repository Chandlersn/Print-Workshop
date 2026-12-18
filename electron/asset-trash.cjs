'use strict'
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const storage = require('./asset-storage.cjs')
const { resolveInsideDataDir } = require('./store.cjs')
const pools = [storage.MANAGED_POOL, storage.EPHEMERAL_POOL, storage.PHOTO_POOL]
const idPattern = /^[a-f0-9]{32}$/
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex')
function directory(dir, create = false) {
  if (create) fs.mkdirSync(dir, { recursive: true })
  if (!fs.lstatSync(dir).isDirectory()) throw Error('原件或回收站目录异常')
  return dir
}
function root() { return resolveInsideDataDir('asset-trash') }
function regular(file) {
  const stat = fs.lstatSync(file, { bigint:true })
  if (!stat.isFile() || stat.nlink !== 1n) throw Error('回收站文件异常')
  return stat
}
function read(file) { regular(file); return fs.readFileSync(file) }
function kept(id, verify = false) {
  if (typeof id !== 'string' || !idPattern.test(id)) throw Error('原件记录无效')
  const dir = directory(path.join(directory(root()), id))
  const manifest = path.join(dir, 'entry.json')
  const indexStat = regular(manifest)
  const { hash, pool, ext, metaHash, at, name } = JSON.parse(fs.readFileSync(manifest))
  if (!pools.includes(pool) || !['jpg','png'].includes(ext) || typeof hash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(hash) || !Number.isFinite(at)) throw Error('回收站索引无效')
  const image = path.join(dir, 'original.' + ext), meta = path.join(dir, 'original.json')
  const imageStat = regular(image), metaStat = regular(meta)
  const bytes = Number(imageStat.size + metaStat.size)
  const fingerprint = digest([indexStat,imageStat,metaStat].map(stat =>
    [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join('/')).join('|'))
  if (verify) {
    const data = read(meta), info = JSON.parse(data)
    if (digest(data) !== metaHash || digest(read(image)) !== hash || info.id !== 'asset_' + hash ||
      info.path !== pool + '/' + hash + '.' + ext) throw Error('回收站原件校验失败')
  }
  return { dir, manifest, image, meta, metaHash, ext, entry: { id, hash, pool, name, at, bytes, fingerprint, expired: Date.now() - at >= 30 * 86400000 } }
}

// Verify copies on the data disk before allowing cleanup to unlink either source file.
function stage(item) {
  const id = crypto.randomBytes(16).toString('hex')
  const dir = path.join(directory(root(), true), id)
  fs.mkdirSync(dir)
  const ext = item.image.name.split('.').pop()
  const meta = read(item.meta.file)
  const info = { hash: item.hash, pool: item.pool, name: String(JSON.parse(meta).name || ''), at: Date.now(), ext, metaHash: digest(meta) }
  try {
    fs.copyFileSync(item.image.file, path.join(dir, 'original.' + ext), fs.constants.COPYFILE_EXCL)
    fs.copyFileSync(item.meta.file, path.join(dir, 'original.json'), fs.constants.COPYFILE_EXCL)
    fs.writeFileSync(path.join(dir, 'entry.json'), JSON.stringify(info), { flag: 'wx' })
    kept(id, true)
  } catch (err) {
    for (const name of ['entry.json', 'original.json', 'original.' + ext]) {
      try { fs.unlinkSync(path.join(dir, name)) } catch {}
    }
    try { fs.rmdirSync(dir) } catch {}
    throw err
  }
}
function list() {
  if (!fs.existsSync(root())) return []
  return fs.readdirSync(directory(root())).filter(id => idPattern.test(id)).map(id => {
    try { return kept(id).entry } catch { return { id, invalid: true } }
  }).sort((a,b) => b.at - a.at)
}
function remove(item) {
  for (const file of [item.image, item.meta, item.manifest]) fs.unlinkSync(file)
  fs.rmdirSync(item.dir)
}
function copyBack(id) {
  const item = kept(id, true)
  const { hash, pool } = item.entry
  for (const candidate of pools) {
    const dir = storage.poolDir(candidate)
    if (!fs.existsSync(dir)) continue
    directory(dir)
    for (const ext of ['jpg', 'png', 'jpeg', 'json']) {
      const file = path.join(dir, hash + '.' + ext)
      if (!fs.lstatSync(file, { throwIfNoEntry: false })) continue
      if (candidate !== pool || ![item.ext, 'json'].includes(ext) ||
          digest(read(file)) !== (ext === 'json' ? item.metaHash : hash))
        throw Error('已有同名原件或记录冲突，未覆盖任何文件')
    }
  }
  const dir = directory(storage.poolDir(pool), true)
  for (const [src, ext, expected] of [[item.image, item.ext, hash], [item.meta, 'json', item.metaHash]]) {
    const target = path.join(dir, hash + '.' + ext)
    if (!fs.existsSync(target)) fs.copyFileSync(src, target, fs.constants.COPYFILE_EXCL)
    if (digest(read(target)) !== expected) throw Error('恢复校验失败，已保留回收站副本')
  }
  require('./designs.cjs').assetInfo('asset_' + hash)
  require('./asset-reminder.cjs').record(['asset_' + hash])
  return item
}
function restore(id) {
  const item = copyBack(id)
  remove(item)
  return item.entry
}
// A stale binding or restored project can make the recycled copy the only
// usable original again. Check at recommendation time AND immediately before erase.
function protectedHashes(entries) {
  const { refs } = require('./asset-audit-references.cjs').collectReferences()
  const protectedSet = new Set()
  for (const hash of new Set(entries.map(item => item.hash))) {
    const id = 'asset_' + hash
    if (!refs.has(id)) continue
    try { require('./designs.cjs').assetInfo(id) }
    catch { protectedSet.add(hash) }
  }
  return protectedSet
}
function targets(ids, fingerprints) {
  if (!Array.isArray(ids) || !ids.length) throw Error('未选择回收站原件')
  if (fingerprints !== undefined && (!Array.isArray(fingerprints) || fingerprints.length !== ids.length ||
    fingerprints.some(f => typeof f !== 'string' || !/^[a-f0-9]{64}$/.test(f)))) throw Error('回收站清单已失效，请重新核对')
  return new Map(ids.map((id, i) => [id, fingerprints?.[i]]))
}
// 在工作线程中读取原件并校验内容，提交时按同一份清单同步复核文件身份和最新引用。
function verify(ids, fingerprints) {
  const verified = new Map()
  for (const [id, expected] of targets(ids, fingerprints)) {
    const { entry } = kept(id, true)
    if (expected && expected !== entry.fingerprint) throw Error('所选副本已变化，请重新核对')
    verified.set(id, entry.fingerprint)
  }
  return verified
}
function erase(ids, expiredOnly, recommendedOnly = false, verified) {
  const items = [...targets(ids).keys()].map(id => {
    const item = kept(id, !verified)
    if (verified && verified.get(id) !== item.entry.fingerprint) throw Error('所选副本已变化，请重新核对')
    return item
  })
  if (expiredOnly && items.some(item => !item.entry.expired)) throw Error('回收时间不足 30 天')
  if (recommendedOnly) require('./asset-reminder.cjs').checkRecommended(items.map(item => item.entry))
  if (protectedHashes(items.map(item => item.entry)).size) throw Error('仍有素材引用缺失原件，已保留回收站副本')
  let removed = 0
  for (const item of items) {
    try { remove(item); removed++ }
    catch {
      if (!fs.existsSync(item.image)) removed++
      throw Error(`清理中断，已删除 ${removed} / ${items.length} 份原件。请核对剩余副本和异常记录。`)
    }
  }
  return items.length
}
module.exports = { stage, list, restore, erase, verify, protectedHashes, copyBack }
