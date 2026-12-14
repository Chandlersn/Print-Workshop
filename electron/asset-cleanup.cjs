// Only a single, intact image/metadata pair can be reclaimed. An ID alone
// cannot identify which copy the user reviewed when several pools contain it.
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const storage = require('./asset-storage.cjs')
const designs = require('./designs.cjs')
const { resolveInsideDataDir } = require('./store.cjs')
const HASH = /^[a-f0-9]{64}$/
const ORIGINAL = /^([a-f0-9]{64})\.(png|jpe?g|json)$/i

function ordinaryDirectory(dir, optional) {
  const st = fs.lstatSync(dir, { throwIfNoEntry: false })
  if (!st && optional) return false
  if (!st?.isDirectory() || st.isSymbolicLink()) throw Error('素材目录不可访问或包含链接，已停止清理')
  return true
}

// Use direct lookups for a single discard, and one directory walk for batches.
function inventory(only) {
  const groups = new Map()
  for (const pool of designs.ASSET_POOLS) {
    const dir = storage.poolDir(pool)
    if (!ordinaryDirectory(dir, pool !== storage.MANAGED_POOL || !process.env.PRINTPRESS_ASSET_DIR)) continue
    const small = only && only.size <= 8 && process.platform === 'win32'
    const names = small
      ? [...only].flatMap(hash => ['png', 'jpg', 'jpeg', 'json'].map(ext => `${hash}.${ext}`))
      : fs.readdirSync(dir)
    for (const name of names) {
      const match = ORIGINAL.exec(name)
      if (!match) continue
      const hash = match[1].toLowerCase()
      if (only && !only.has(hash)) continue
      const file = path.join(dir, name)
      const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false })
      if (!stat && small) continue
      if (!groups.has(hash)) groups.set(hash, [])
      groups.get(hash).push({ pool, name, file, stat })
    }
  }
  return groups
}

function identity(st) {
  if (!st?.isFile() || st.isSymbolicLink() || st.nlink !== 1n || st.size === 0n) return null
  return [st.dev, st.ino, st.ctimeNs, st.mtimeNs, st.size].join('/')
}
function unchanged(row) {
  ordinaryDirectory(path.dirname(row.file))
  return identity(row.stat) === identity(fs.lstatSync(row.file, { bigint: true }))
}
function pair(hash, rows) {
  if (rows?.length !== 2 || rows[0].pool !== rows[1].pool) return null
  const image = rows.find(row => row.name === hash + '.png' || row.name === hash + '.jpg')
  const meta = rows.find(row => row.name === hash + '.json')
  if (!image || !meta || !identity(image.stat) || !identity(meta.stat) || meta.stat.size > 1048576n) return null
  const pool = image.pool
  const fingerprint = crypto.createHash('sha256')
    .update([pool, image.name, identity(image.stat), identity(meta.stat)].join('|')).digest('hex')
  return { hash, assetId: 'asset_' + hash, pool, fingerprint, image, meta }
}
function inspect(item) {
  const asset = designs.assetInfo(item.assetId) // validates path, MIME, size, dimensions and SHA-256
  if (asset.path !== item.pool + '/' + item.image.name || !unchanged(item.image) || !unchanged(item.meta)) return null
  return asset
}
function candidates(groups, refs) {
  const items = []
  let skipped = 0
  for (const [hash, rows] of groups) {
    if (refs.has('asset_' + hash)) continue
    const item = pair(hash, rows)
    let asset
    try { if (item) asset = inspect(item) } catch { /* keep damaged files for inspection */ }
    if (!asset) { skipped++; continue }
    const { image, meta, ...details } = item
    items.push({ ...details, name: asset.name, bytes: Number(image.stat.size + meta.stat.size),
      files: [asset.path, item.pool + '/' + meta.name] })
  }
  return { items, skipped }
}
function selected(hashes, fingerprints) {
  if (!Array.isArray(hashes) || hashes.some(h => typeof h !== 'string' || !HASH.test(h))) throw Error('清理清单无效')
  if (fingerprints !== undefined && (!Array.isArray(fingerprints) || fingerprints.length !== hashes.length ||
    fingerprints.some(f => typeof f !== 'string' || !HASH.test(f)))) throw Error('清理清单已失效，请重新扫描')
  return new Map(hashes.map((hash, i) => [hash, fingerprints?.[i]]))
}
function verify(hashes, fingerprints) {
  const targets = selected(hashes, fingerprints)
  const { items } = candidates(inventory(new Set(targets.keys())), new Set())
  return new Map(items.filter(item => !targets.get(item.hash) || targets.get(item.hash) === item.fingerprint)
    .map(item => [item.hash, item.fingerprint]))
}

function removeThumbnail(hash) {
  const dir = resolveInsideDataDir('design-thumbnails')
  if (!ordinaryDirectory(dir, true)) return 0
  const file = path.join(dir, hash + '.png')
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!stat?.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) return 0
  fs.unlinkSync(file)
  return stat.size
}

// verified is supplied only by our worker, never by the renderer. Synchronous
// callers perform the same digest and file checks here before removing a pair.
function purge(hashes, refs, { fingerprints, onlyPool, temporary, recycle } = {}, verified) {
  const targets = selected(hashes, fingerprints)
  const groups = inventory(new Set(targets.keys()))
  const result = { removed: 0, kept: 0, skipped: 0, bytes: 0, failed: [], cacheFailures: 0 }
  for (const [hash, expected] of targets) {
    if (refs.has('asset_' + hash)) { result.kept++; continue }
    const item = pair(hash, groups.get(hash))
    if (!item || (onlyPool && item.pool !== onlyPool) || (expected && expected !== item.fingerprint) ||
        (verified && verified.get(hash) !== item.fingerprint)) { result.skipped++; continue }
    try {
      if (!verified) {
        const asset = inspect(item)
        if (!asset || (temporary && (asset.source !== 'ephemeral' || item.pool === storage.PHOTO_POOL))) { result.skipped++; continue }
      }
      if (!unchanged(item.image) || !unchanged(item.meta)) { result.skipped++; continue }
      if (recycle) {
        require('./asset-trash.cjs').stage(item)
        if (!unchanged(item.image) || !unchanged(item.meta)) { result.skipped++; continue }
      }
      fs.unlinkSync(item.image.file)
      result.bytes += Number(item.image.stat.size)
      if (!unchanged(item.meta)) throw Error('素材记录已变化')
      fs.unlinkSync(item.meta.file)
      result.bytes += Number(item.meta.stat.size)
      result.removed++
      try { result.bytes += removeThumbnail(hash) } catch { result.cacheFailures++ }
    } catch { result.failed.push(hash) }
  }
  return result
}

module.exports = { inventory, candidates, verify, purge }
