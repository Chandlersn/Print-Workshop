'use strict'
// Directory snapshots, no shell, archive extraction, or mutation of the source.
const fs = require('fs')
const io = fs.promises
const path = require('path')
const crypto = require('crypto')
const { Worker } = require('node:worker_threads')
const { LOCK_NAME } = require('./data-lock.cjs')
const { MANAGED_POOL } = require('./asset-storage.cjs')
const FORMAT = 1
const PARTIAL_FORMAT = 2
const reportName = '缺失素材清单.txt'
function missingReport(missing) {
  return ['备份前已缺少以下原件，现有文件和引用记录均已保留。重新导入相同原图可恢复关联。',
    ...missing.map(row => row.sources.join('、') + '\t' + row.id), ''].join('\r\n')
}
const manifestName = 'printpress-backup.json'
const hash = data => crypto.createHash('sha256').update(data).digest('hex')
function safe(rel) {
  if (typeof rel !== 'string' || rel.split('/').some(name => !name || /[:\\<>"|?*\x00-\x1f]|[ .]$/.test(name) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name))) throw Error('备份中包含无效路径')
  return rel
}
async function directory(dir) {
  const abs = path.resolve(dir)
  if (!(await io.lstat(abs)).isDirectory()) throw Error('目录不可用或包含链接 ' + abs)
  return io.realpath(abs)
}
function separate(a, b, strict = false) {
  for (const [left, right] of strict ? [[a,b],[b,a]] : [[a,b]]) {
    const rel = path.relative(left, right)
    if (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep)) throw Error('备份、恢复和工作目录不能相同或互相嵌套')
  }
}
function check(signal) {
  if (signal?.aborted) throw Error('操作已取消，未发布副本')
}
async function inventory(root, skipLock = false, signal) {
  const files = new Map()
  async function walk(dir, prefix) {
    for (const name of (await io.readdir(dir)).sort()) {
      check(signal)
      const rel = safe(prefix + name), file = path.join(dir, name)
      if (skipLock && rel === LOCK_NAME) continue
      if (skipLock && (rel.startsWith('package-tx/') || rel.startsWith('package-staging/') || /\.tmp$/i.test(name))) {
        throw Error('请先完成或取消临时事务，再重新备份 ' + rel)
      }
      const stat = await io.lstat(file, { bigint: true })
      if (stat.isDirectory()) await walk(file, rel + '/')
      else if (stat.isFile() && stat.nlink === 1n) files.set(rel, {
        size: Number(stat.size), stamp: [stat.dev, stat.ino, stat.mtimeNs, stat.ctimeNs, stat.size].join(':'),
      })
      else throw Error('拒绝复制链接或特殊文件 ' + rel)
    }
  }
  await walk(root, '')
  return files
}
async function sha(file, signal) {
  const digest = crypto.createHash('sha256')
  for await (const chunk of fs.createReadStream(file)) { check(signal); digest.update(chunk) }
  return digest.digest('hex')
}
function targetName(rel, external) {
  const [prefix, ...parts] = safe(rel).split('/')
  if (!parts.length || (prefix !== 'data' && !(external && prefix === 'assets'))) throw Error('备份根目录无效')
  if (prefix === 'assets') return MANAGED_POOL + '/' + parts.join('/')
  if (external && parts[0] === MANAGED_POOL) parts[0] = 'legacy-design-assets'
  if ([LOCK_NAME, 'package-tx', 'package-staging'].includes(parts[0])) throw Error('不允许恢复活动锁或未完成事务')
  return parts.join('/')
}
function validateFiles(files, external) {
  const targets = new Set()
  for (const file of files) {
    const name = targetName(file.path, external).toLowerCase()
    if (targets.has(name) || !Number.isSafeInteger(file.size) || file.size < 0 || !/^[a-f0-9]{64}$/.test(file.sha256))
      throw Error('备份清单重复或损坏')
    targets.add(name)
  }
}
function validateData(dir, entries, { signal, progress, prefix = '', assetDir = '' }) {
  check(signal)
  const files = new Map()
  for (const file of entries) {
    if (!file.path.startsWith(prefix)) continue
    const rel = file.path.slice(prefix.length)
    if (rel === 'projects.json' || rel.startsWith('archive/') || rel.startsWith('print-bg/')) files.set(rel, file.sha256)
  }
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'workspace-verify-worker.cjs'), {
      env: { ...process.env, PRINTPRESS_DATA_DIR: dir, PRINTPRESS_ASSET_DIR: assetDir },
      workerData: { files },
    })
    const cancel = () => worker.terminate()
    let result, failure
    signal?.addEventListener('abort', cancel, { once: true })
    worker.on('message', msg => {
      if (msg.count === undefined) result = msg
      else if (!signal?.aborted) {
        try { progress?.(msg.count, msg.total, 'verify') }
        catch (error) { failure = error; cancel() }
      }
    })
    worker.once('error', err => { failure = err })
    // Wait for worker file handles to close before renaming or cleaning up the staging directory.
    worker.once('exit', code => {
      signal?.removeEventListener('abort', cancel)
      if (signal?.aborted) reject(Error('操作已取消，未发布副本'))
      else if (failure || code || !result?.ok) reject(failure || Error(result?.error || '工作区校验未完成'))
      else resolve(result.missing)
    })
  })
}
async function publish(parent, type, size, write, signal) {
  const info = await io.statfs(parent)
  if (info.bavail * info.bsize < size + 1024 * 1024) throw Error('目标磁盘剩余空间不足')
  const name = 'PrintPress-' + type + '-' + Date.now() + '-' + crypto.randomBytes(6).toString('hex')
  const stage = path.join(parent, '.' + name + '.partial'), target = path.join(parent, name)
  await io.mkdir(stage)
  try {
    const result = await write(stage)
    check(signal)
    if (fs.existsSync(target)) throw Error('目标目录已存在，拒绝覆盖')
    await io.rename(stage, target)
    return { ...result, path: target, bytes: size }
  } catch (err) {
    // Only the exclusively created staging directory is eligible for removal.
    if (path.dirname(stage) === parent && path.basename(stage) === '.' + name + '.partial') {
      await io.rm(stage, { recursive: true, force: true }).catch(() => {})
    }
    throw err
  }
}
async function copyVerified(src, dest, file, signal) {
  check(signal)
  await io.mkdir(path.dirname(dest), { recursive: true })
  const stat = await io.lstat(src)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size !== file.size) throw Error('文件大小或类型变化 ' + file.path)
  await io.copyFile(src, dest, fs.constants.COPYFILE_EXCL)
  const sum = await sha(dest, signal)
  if (sum !== (file.sha256 || await sha(src, signal))) throw Error('文件校验失败 ' + file.path)
  return sum
}
async function backup({ dataDir, assetDir, destination, version, progress, signal }) {
  const roots = { data: await directory(dataDir) }
  if (assetDir) {
    roots.assets = await directory(assetDir)
    separate(roots.data, roots.assets, true)
  }
  const parent = await directory(destination), entries = [], snapshots = new Map()
  let size = 0
  for (const [name, root] of Object.entries(roots)) {
    separate(root, parent)
    const files = await inventory(root, name === 'data', signal)
    snapshots.set(name, files)
    for (const [rel, item] of files) {
      entries.push({ path: name + '/' + rel, size: item.size })
      size += item.size
    }
  }
  return publish(parent, 'backup', size, async stage => {
    let count = 0
    await io.mkdir(path.join(stage, 'data'))
    if (assetDir) await io.mkdir(path.join(stage, 'assets'))
    for (const file of entries) {
      const [name, ...parts] = file.path.split('/')
      file.sha256 = await copyVerified(path.join(roots[name], ...parts), path.join(stage, file.path), file, signal)
      progress?.(++count, entries.length)
    }
    validateFiles(entries, !!assetDir)
    const missing = await validateData(path.join(stage, 'data'), entries, {
      signal, progress, prefix: 'data/', assetDir: assetDir ? path.join(stage, 'assets') : '',
    })
    for (const [name, root] of Object.entries(roots)) {
      const before = snapshots.get(name), after = await inventory(root, name === 'data', signal)
      if (before.size !== after.size || [...before].some(([rel, item]) => item.stamp !== after.get(rel)?.stamp))
        throw Error('工作目录在备份过程中发生变化，请重试')
    }
    const manifest = { format: FORMAT, version, createdAt: new Date().toISOString(), external: !!assetDir, files: entries }
    if (missing.length) {
      manifest.format = PARTIAL_FORMAT
      manifest.missing = missing
      await io.writeFile(path.join(stage, reportName), missingReport(missing), { flag: 'wx' })
    }
    await io.writeFile(path.join(stage, manifestName), JSON.stringify({ manifest, checksum: hash(JSON.stringify(manifest)) }), { flag: 'wx' })
    return { count: entries.length, external: !!assetDir, missingCount: missing.length }
  }, signal)
}
async function restore({ dataDir, assetDir, source, destination, version, progress, signal }) {
  const root = await directory(source), parent = await directory(destination)
  separate(root, parent)
  for (const current of [dataDir, assetDir].filter(Boolean)) {
    const live = await directory(current)
    separate(live, parent)
    separate(live, root, true)
  }
  const inventoryBefore = await inventory(root, false, signal)
  if (!inventoryBefore.has(manifestName)) throw Error('请选择包含备份清单的目录')
  const { manifest, checksum } = JSON.parse(await io.readFile(path.join(root, manifestName), 'utf8'))
  if (!manifest || hash(JSON.stringify(manifest)) !== checksum || ![FORMAT, PARTIAL_FORMAT].includes(manifest.format))
    throw Error('备份清单损坏或格式不支持')
  const partial = manifest.format === PARTIAL_FORMAT
  if (partial && (!Array.isArray(manifest.missing) || !manifest.missing.length || !inventoryBefore.has(reportName)))
    throw Error('缺失素材清单不完整')
  // These releases share backup formats. All current reference checks still apply.
  const beta = value => Number(/^1\.4\.0-beta\.(\d+)$/.exec(value)?.[1])
  const stableVersions = ['0.9.0', '1.0.0', '1.0.1', '1.0.2', '1.0.3', '1.0.4', '1.0.5', '1.0.6', '1.3.0']
  const savedVersion = stableVersions.indexOf(manifest.version)
  const compatible = (savedVersion >= 0 && savedVersion < stableVersions.indexOf(version)) ||
    (beta(version) >= 9 && beta(manifest.version) <= beta(version))
  if (!compatible && (!version || manifest.version !== version))
    throw Error('备份版本不匹配，请使用创建备份时的批印坊版本')
  const { files, external } = manifest
  if (!Array.isArray(files) || files.length + (partial ? 2 : 1) !== inventoryBefore.size || files.some(file => !inventoryBefore.has(file.path)))
    throw Error('备份文件有缺失或额外内容')
  validateFiles(files, external)
  return publish(parent, 'restored', files.reduce((sum, file) => sum + file.size, 0), async stage => {
    const expected = []
    for (const file of files) {
      const rel = targetName(file.path, external)
      await copyVerified(path.join(root, file.path), path.join(stage, rel), file, signal)
      expected.push({ path: rel, sha256: file.sha256 })
      progress?.(expected.length, files.length)
    }
    const missing = await validateData(stage, expected, { signal, progress })
    if (JSON.stringify(missing) !== JSON.stringify(partial ? manifest.missing : []) ||
        (partial && await sha(path.join(root, reportName), signal) !== hash(missingReport(missing)))) {
      throw Error((missing[0]?.sources.join('、') || '备份') + ' 与缺失素材清单不符，已停止恢复')
    }
    return { count: files.length, external, expected, missingCount: missing.length }
  }, signal)
}
async function verifyRestored({ path: dir, expected }, signal, progress) {
  const root = await directory(dir), found = await inventory(root, false, signal)
  if (found.size !== expected.length || root !== dir) throw Error('恢复目录已经发生变化，请重新恢复')
  let count = 0
  for (const file of expected) {
    if (!found.has(file.path) || await sha(path.join(root, file.path), signal) !== file.sha256)
      throw Error('恢复目录复核失败 ' + file.path)
    progress?.(++count, expected.length, 'recheck')
  }
}
module.exports = { backup, restore, verifyRestored }
