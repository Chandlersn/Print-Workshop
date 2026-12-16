// Deliberately avoid store.loadJson: it may recover corrupt files by writing to disk.
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const ID = /^asset_[a-f0-9]{64}$/
const DESIGN = /^design_[a-f0-9]{24}$/
const root = process.env.PRINTPRESS_DATA_DIR
const CHANGED = '扫描期间数据发生变化'

// The audit runs in a worker. The final deletion check must also work synchronously
// under the writer lock, with no yield between reading references and deleting.
function collectReferences({ audit = false, usage = false, catalog = false, includeCache = true, includeLibrary = () => true, protectedIds = [] } = {}) {
  const refs = new Map(), issues = [], reads = new Map()
  const issue = (area, reason) => issues.push({ area, reason })
  const labels = new Map()
  const designRefs = new Set()
  const isObject = value => value && typeof value === 'object' && !Array.isArray(value)
  function read(relative, optional = false) {
    const file = path.join(root, ...relative.split('/'))
    try {
      const before = fs.lstatSync(file)
      if (!before.isFile() || before.isSymbolicLink() || before.size > 64 * 1024 * 1024) throw Error('invalid')
      const raw = fs.readFileSync(file, 'utf8'), after = fs.lstatSync(file)
      if (before.size !== after.size || before.ctimeMs !== after.ctimeMs || before.mtimeMs !== after.mtimeMs || before.ino !== after.ino) throw Error('changed')
      reads.set(relative, { ctimeMs: after.ctimeMs, size: after.size, mtimeMs: after.mtimeMs, ino: after.ino })
      const data = JSON.parse(raw)
      if (data === null) throw Error('invalid')
      return data
    } catch (err) {
      if (optional && err.code === 'ENOENT') {
        // A quarantined index means the missing original is not a fresh store.
        const parent = path.dirname(file), prefix = `${path.basename(file)}.corrupt-`
        try { if ((fs.readdirSync(parent)).some(name => name.startsWith(prefix) || name === `${path.basename(file)}.bak`)) throw Error('corrupt') }
        catch (e) { if (e.message === 'corrupt' || e.code !== 'ENOENT') { issue(relative, '索引缺失或不可读取'); return null } }
        reads.set(relative, null); return []
      }
      issue(relative, err.message === 'changed' ? CHANGED : '引用数据缺失、损坏或扫描时发生变化'); return null
    }
  }
  function list(name) {
    const result = read(`${name}.json`, true)
    if (result === null) return []
    if (!Array.isArray(result) || !result.every(isObject)) { issue(`${name}.json`, '索引格式无效'); return [] }
    return result
  }
  function add(id, type, name) {
    if (id == null || id === '') return
    if (typeof id !== 'string' || !ID.test(id)) { issue(type, '素材标识无效'); return }
    if (!refs.has(id)) refs.set(id, [])
    if (type === '工程' || type === '模板固定版本' || type === '单人底图' || type === '模板底图') designRefs.add(id)
    if (!audit) return
    const label = String(name || '').slice(0, 120)
    if (!labels.has(id)) labels.set(id, new Set())
    const key = type + '|' + label
    if (labels.get(id).has(key)) return
    labels.get(id).add(key)
    refs.get(id).push({ type, name: label })
  }
  const library = list('asset-library'), bindings = list('photo-bindings')
  const heads = list('designs'), templates = list('templates'), records = list('record-designs')
  const datasets = audit || usage ? list('datasets') : []
  const printJobs = audit ? list('print-jobs') : []
  const [overrides, cache, singles, states, jobs] = [
    'photo-overrides', 'photo-processing-cache', 'photo-processing-singles', 'photo-processing', 'photo-processing-jobs',
  ].map(name => catalog ? [] : list(name))
  if (!Array.isArray(protectedIds) || protectedIds.some(id => typeof id !== 'string' || !ID.test(id))) issue('草稿', '草稿素材清单无效')
  else for (const id of protectedIds) add(id, '草稿', '')
  const dsNames = new Map(datasets.map(item => [item?.id, item?.name || item?.id]))
  for (const item of library) {
    if (typeof item.assetId !== 'string' || !ID.test(item.assetId)) issue('asset-library.json', '素材标识无效')
    else if (includeLibrary(item)) add(item.assetId, '素材库', item.displayName || item.assetId)
  }
  for (const binding of bindings) {
    if (!Array.isArray(binding.files) || !binding.files.every(isObject)) { issue('名单照片', '照片绑定格式无效'); continue }
    for (const file of binding.files) add(file?.assetId, '名单照片', dsNames.get(binding.datasetId) || binding.datasetId)
  }
  for (const row of overrides) add(row?.assetId, '照片覆盖', dsNames.get(row?.datasetId) || row?.datasetId)
  if (includeCache) for (const row of cache) {
    for (const id of [row?.sourceAssetId, row?.assetId, row?.restoreAssetId]) add(id, '照片处理缓存', '')
  }
  for (const row of singles) for (const id of [row?.sourceAssetId, row?.assetId, row?.restoreAssetId]) add(id, '单人照片修改', dsNames.get(row?.datasetId) || row?.datasetId)
  for (const row of states) {
    if (row?.items && (typeof row.items !== 'object' || Array.isArray(row.items))) { issue('照片处理', '处理结果格式无效'); continue }
    for (const [source, output] of Object.entries(row.items || {})) {
      const label = dsNames.get(row.datasetId) || row.datasetId
      add(source, '照片处理原件', label)
      add(output, '照片处理结果', label)
    }
  }
  for (const row of jobs) {
    if (row.completedAssets !== undefined && !Array.isArray(row.completedAssets)) { issue('照片处理任务', '已完成素材清单无效'); continue }
    for (const id of row.completedAssets || []) add(id, '照片处理任务', dsNames.get(row.datasetId) || row.datasetId)
  }
  const headMap = new Map(heads.map(row => [row?.id, row]))
  if (headMap.size !== heads.length) issue('工程', '工程索引含重复标识')
  const versions = new Map()
  function addVersion(ref, type, name) {
    if (!ref || !DESIGN.test(ref.id || '') || !Number.isSafeInteger(ref.revision) || ref.revision < 1) { issue(type, '工程版本引用无效'); return }
    const head = headMap.get(ref.id)
    if (!head || !Number.isSafeInteger(head.revision) || ref.revision > head.revision) { issue(type, '引用的底图版本不存在'); return }
    const key = `${ref.id}:${ref.revision}`
    if (!versions.has(key)) versions.set(key, { ref, consumers: [] })
    versions.get(key).consumers.push({ type, name: String(name || ref.id).slice(0, 120) })
  }
  for (const head of heads) addVersion({ id: head?.id, revision: head?.revision }, '工程', head?.name)
  for (const template of templates) {
    if (typeof template?.background === 'string' && template.background.startsWith('asset_')) add(template.background, '模板底图', template.name)
    if (template.backgroundDesign != null) addVersion(template.backgroundDesign, '模板固定版本', template.name)
  }
  for (const record of records) addVersion(record?.designRef, '单人底图', dsNames.get(record?.datasetId) || record?.datasetId)
  for (const { ref, consumers } of versions.values()) {
    const head = headMap.get(ref.id)
    if (head.storage != null && !['designs', 'individual-designs'].includes(head.storage)) { issue('工程', '工程存储位置无效'); continue }
    const dir = head.storage === 'individual-designs' ? 'individual-designs' : 'designs'
    try {
      for (const relative of [dir, `${dir}/${ref.id}`]) {
        const stat = fs.lstatSync(path.join(root, ...relative.split('/')))
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('invalid')
      }
    } catch { issue('工程', '工程目录不可读取或类型异常'); continue }
    const doc = read(`${dir}/${ref.id}/${ref.revision}.json`)
    if (!doc || doc.id !== ref.id || doc.revision !== ref.revision || !doc.assets || typeof doc.assets !== 'object' || Array.isArray(doc.assets)) { issue('工程', '工程版本数据无效'); continue }
    if (doc.layers != null && (!Array.isArray(doc.layers) || doc.layers.some(layer =>
      !isObject(layer) || (layer.type === 'image' && !layer.variable && !Object.hasOwn(doc.assets, layer.assetId))))) issue('工程', '图层引用的素材记录不完整')
    for (const id of Object.keys(doc.assets)) for (const consumer of consumers) add(id, consumer.type, consumer.name)
  }
  // A list filter needs only classification. Never use this partial result for deletion.
  if (catalog) {
    if (issues.length) throw Error(issues[0].area + ' · ' + issues[0].reason)
    return { designRefs, bindings, library }
  }
  const txDir = path.join(root, 'package-tx')
  try {
    const st = fs.lstatSync(txDir, { throwIfNoEntry: false })
    if (st && (!st.isDirectory() || st.isSymbolicLink())) throw Error('invalid')
    for (const name of st ? fs.readdirSync(txDir) : []) {
      if (!/^tx_[a-f0-9]{24}\.json$/.test(name)) continue
      const tx = read('package-tx/' + name)
      if (!tx || tx.txId + '.json' !== name || !Array.isArray(tx.images) ||
          !tx.images.every(id => typeof id === 'string' && ID.test(id))) {
        issue('工程包导入', '待恢复的事务记录无效')
        continue
      }
      for (const id of tx.images) add(id, '工程包导入', tx.newDesignId)
    }
  } catch { issue('工程包导入', '事务目录不可读取') }
  const staging = path.join(root, 'photo-import-staging')
  try {
    const st = fs.lstatSync(staging)
    if (!st.isDirectory() || st.isSymbolicLink()) throw Error('invalid')
    for (const name of fs.readdirSync(staging)) {
      if (name === 'active.lock') {
        const lock = fs.lstatSync(path.join(staging, name))
        if (!lock.isFile() || lock.isSymbolicLink()) issue('照片导入暂存', '任务锁异常')
        continue
      }
      if (!/^[a-f0-9-]{36}$/.test(name)) { issue('照片导入暂存', '任务目录名称无效'); continue }
      let taskDir
      try { taskDir = fs.lstatSync(path.join(staging, name)) }
      catch { issue('照片导入暂存', '任务目录不可读取'); continue }
      if (!taskDir.isDirectory() || taskDir.isSymbolicLink()) { issue('照片导入暂存', '任务目录无效'); continue }
      const journal = read(`photo-import-staging/${name}/journal.json`)
      if (!journal || !Array.isArray(journal.assets) || !Array.isArray(journal.binding?.files)) { issue('照片导入暂存', '任务记录无效'); continue }
      for (const row of [...journal.assets, ...journal.binding.files]) {
        if (!isObject(row)) issue('照片导入暂存', '素材记录无效')
        else add(row.assetId, '照片导入任务', '')
      }
    }
  } catch (err) { if (err.code !== 'ENOENT') issue('照片导入暂存', '任务目录不可读取') }
  // Indexes may be atomically replaced while this low-priority scan is running.
  for (const [relative, previous] of reads) {
    try {
      const now = fs.lstatSync(path.join(root, ...relative.split('/')))
      if (!previous || now.ctimeMs !== previous.ctimeMs || now.size !== previous.size || now.mtimeMs !== previous.mtimeMs || now.ino !== previous.ino) issue(relative, CHANGED)
    } catch (err) { if (previous || err.code !== 'ENOENT') issue(relative, CHANGED) }
  }
  if (!audit && issues.length) {
    const action = usage ? '空间盘点' : '素材清理'
    const error = new Error(issues[0].area + ' · ' + issues[0].reason + '，已停止' + action)
    if (issues.every(entry => entry.reason === CHANGED)) error.code = 'ASSET_INDEX_CHANGED'
    throw error
  }
  return { refs, issues, bindings, datasets, designRefs, templates, library, printJobs, add, issue }
}

async function references() {
  const { refs, issues, printJobs, add, issue } = collectReferences({ audit: true })
  // Print archives own independent copies; naming a copy here does not make
  // the archive dependent on the current original or permit deleting either.
  for (const job of printJobs) {
    if (!job?.snapshot) continue
    const match = /^archive\/(\d{4}-\d{2})\/(job_[a-z0-9]+)\/snapshot\.html$/.exec(job.snapshot)
    if (!match || match[2] !== job.id) { issue('打印归档', '历史快照路径无效'); continue }
    const parts = ['archive', match[1], match[2]]
    try {
      for (let n = 1; n <= parts.length; n++) {
        const stat = await fs.promises.lstat(path.join(root, ...parts.slice(0, n)))
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('invalid')
      }
      const snapshot = await fs.promises.lstat(path.join(root, ...parts, 'snapshot.html'))
      if (!snapshot.isFile() || snapshot.isSymbolicLink()) throw Error('invalid')
    } catch { issue('打印归档', '历史快照不可读取或类型异常'); continue }
    if (job.assetsDigest) {
      try {
        const file = path.join(root, ...parts, 'assets.json')
        const stat = await fs.promises.lstat(file)
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > 64 * 1024 * 1024) throw Error('invalid')
        const bytes = await fs.promises.readFile(file)
        if (crypto.createHash('sha256').update(bytes).digest('hex') !== job.assetsDigest) throw Error('changed')
        const ids = JSON.parse(bytes)
        if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !ID.test(id))) throw Error('invalid')
        for (const id of ids) add(id, '历史出片', job.templateName || job.datasetName || job.id)
      } catch { issue('打印归档', '历史素材清单缺失或损坏') }
    }
    const photosDir = path.join(root, ...parts, 'photos')
    let names
    try {
      const st = await fs.promises.lstat(photosDir)
      if (!st.isDirectory() || st.isSymbolicLink()) throw Error('invalid')
      names = await fs.promises.readdir(photosDir)
    } catch (err) { if (err.code !== 'ENOENT') issue('打印归档', '照片副本目录不可读取'); continue }
    for (const name of names) {
      const photo = /^([a-f0-9]{64})\.(png|jpe?g)$/.exec(name)
      if (!photo) { issue('打印归档', '照片副本名称无效'); continue }
      try {
        const file = path.join(photosDir, name), before = await fs.promises.lstat(file)
        if (!before.isFile() || before.isSymbolicLink()) throw Error('invalid')
        const digest = crypto.createHash('sha256')
        for await (const chunk of fs.createReadStream(file)) digest.update(chunk)
        const after = await fs.promises.lstat(file)
        if (!after.isFile() || after.isSymbolicLink() || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ino !== after.ino || digest.digest('hex') !== photo[1]) throw Error('changed')
        add(`asset_${photo[1]}`, '打印归档独立照片副本', job.templateName || job.datasetName || job.id)
      } catch { issue('打印归档', '照片副本损坏、不可读取或扫描时发生变化') }
    }
  }
  return { refs, issues, printJobCount: printJobs.length }
}
module.exports = { references, collectReferences }
