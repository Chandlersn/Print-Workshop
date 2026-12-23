'use strict'
// 任务索引、单次归档及其校验归这里管理。写入沿用原有 JSON 格式。
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { loadJson, saveJson, resolveInsideDataDir } = require('./store.cjs')
const { normalizeFormat, normalizeQuality } = require('./export-formats.cjs')
const { toUserMessage } = require('./user-error.cjs')
const { summarizeOutputs } = require('./output-status.cjs')

const DATA_DIR = process.env.PRINTPRESS_DATA_DIR
const ARCHIVE_ROOT = path.join(DATA_DIR, 'archive')
const JOBS_STORE = 'print-jobs'

function archiveDirectoryForJob(job) {
  if (!job || !job.snapshot) return null
  const parts = typeof job.snapshot === 'string' ? job.snapshot.split('/') : []
  if (!/^job_[a-zA-Z0-9_-]+$/.test(String(job.id))
      || parts.length !== 4 || parts[0] !== 'archive'
      || !/^\d{4}-(0[1-9]|1[0-2])$/.test(parts[1])
      || parts[2] !== job.id || parts[3] !== 'snapshot.html') {
    throw new Error('归档路径异常，保留归档文件')
  }
  const dir = resolveInsideDataDir(parts.slice(0, 3).join('/'))
  for (let i = 1; i <= 3; i++) {
    const part = resolveInsideDataDir(parts.slice(0, i).join('/'))
    let stat
    try { stat = fs.lstatSync(part) } catch (err) { if (err.code === 'ENOENT') continue; throw err }
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('归档目录异常，保留归档文件')
  }
  return dir
}

function removeArchiveDirectory(job) {
  const dir = archiveDirectoryForJob(job)
  if (!dir || !fs.existsSync(dir)) return false
  fs.rmSync(dir, { recursive: true, force: true })
  if (fs.existsSync(dir)) throw new Error('归档目录仍存在')
  try { fs.rmdirSync(path.dirname(dir)) } catch { /* keep a non-empty month directory */ }
  return true
}

/**
 * 留痕：快照 HTML 写入 archive/年-月/<jobId>/snapshot.html，
 * 任务元数据原子写入 print-jobs 存储。
 * 范围字段：partial 标记部分出片（供 UI 标注「部分 N/总」并与全量区分），
 * selection 仅在部分出片时落盘（全量为 null，避免冗余）。
 */
function createJob({ templateId, templateName, datasetId, datasetName, mode, bundle, duplex, groupBy, trial, printOffset, recordCount, totalRows, partial, selection, selectionIds, historyRows, usedAssets, snapshotHtml, photoAssets = [], status, detail, imageNameFields, outputDpi, imageFormat, imageQuality, completedCount }) {
  const imageKind = mode === 'images' ? normalizeFormat(imageFormat) : null
  const quality = imageKind ? normalizeQuality(imageQuality, imageKind) : null
  const now = new Date()
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
  const jobId = `job_${now.getTime().toString(36)}${crypto.randomBytes(3).toString('hex')}`
  // 取消态（点了打印又取消）不落盘快照：无意义且占空间，仅留历史痕迹（状态标「取消」）。
  // 仅 ok / failed 这类「真正出片过」的历史才产出可回看的归档快照。
  const isCanceled = status === 'canceled'
  const snapshotRel = isCanceled ? null : `archive/${month}/${jobId}/snapshot.html`

  const isPartial = Boolean(partial)
  const job = {
    id: jobId,
    createdAt: now.toISOString(),
    templateId: templateId || '', // 供一键重打定位
    templateName: templateName || '',
    datasetId: datasetId || '',
    datasetName: datasetName || '',
    mode: mode || 'pdf', // 'pdf' | 'print' | 'images'
    ...(mode === 'pdf' && bundle ? { bundle } : {}),
    ...(duplex && { duplex }),
    ...(groupBy && { groupBy }),
    ...(mode === 'print' && trial === true ? { trial: true } : {}),
    ...(mode === 'print' && printOffset ? { printOffset: { x: printOffset.x, y: printOffset.y } } : {}),
    recordCount: recordCount || 0,
    totalRows: Number(totalRows) || recordCount || 0,
    partial: isPartial,
    selection: isPartial && Array.isArray(selection) ? selection : null,
    selectionIds: isPartial && Array.isArray(selectionIds) ? selectionIds : (isCanceled && historyRows ? historyRows.map(([id]) => id) : null),
    ...(snapshotRel && historyRows ? { scopeDigest: rowDigest(historyRows),
      ...(historyRows[0]?.length >= 3 && { contentVersion:historyRows[0][2]?.length === 3 ? 2 : 1 }) } : {}),
    status: status || 'ok', // 'ok' | 'failed' | 'canceled'
    detail: detail || '',
    snapshot: snapshotRel,
    ...(mode === 'images' ? {
      imageNameFields: Array.isArray(imageNameFields) ? imageNameFields.slice(0, 2) : [],
      outputDpi: Number(outputDpi) || 300,
      imageFormat: imageKind,
      imageQuality: quality,
      completedCount: Number(completedCount) || 0,
    } : {}),
  }
  const prev = loadJson(JOBS_STORE, { expect: 'array' }) || []
  // 保留最近约 200 条，边界上的联合任务整组保留。历史无上限会让索引膨胀（实测 60 条
  // 带 5000 行 selection 即 3.4MB），而 listJobs 每次都要全量解析，久了会卡主进程。
  // 达到留存上限时，在新索引与恢复备份同步后清理已淘汰任务的归档目录。
  const all = [job, ...prev]
  let limit = 200
  const boundary = all[limit - 1]?.bundle?.id
  while (boundary && all[limit]?.bundle?.id === boundary) limit++
  const next = all.slice(0, limit)
  const evicted = all.slice(limit)
  // 先读通索引，再独占创建本次目录。写照片、快照或索引失败时只回收本次创建的文件。
  const jobDir = archiveDirectoryForJob(job)
  let owned = false
  try {
    if (jobDir) {
      fs.mkdirSync(path.dirname(jobDir), { recursive: true })
      fs.mkdirSync(jobDir)
      owned = true
      if (job.scopeDigest) fs.writeFileSync(path.join(jobDir, 'scope.json'), JSON.stringify(historyRows), { flag: 'wx' })
      // Photo copies already carry their hashes. Record the remaining design
      // assets outside the history index, without retaining another bitmap.
      if (job.status === 'ok' && Array.isArray(usedAssets)) {
        const photos = new Set(photoAssets)
        const ids = [...new Set(usedAssets.filter(id => typeof id === 'string' && /^asset_[a-f0-9]{64}$/.test(id) && !photos.has(id)))]
        if (ids.length) {
          job.assetsDigest = rowDigest(ids)
          fs.writeFileSync(path.join(jobDir, 'assets.json'), JSON.stringify(ids), { flag: 'wx' })
        }
      }
      const snapshot = require('./photo-output.cjs').archivePhotos(jobDir, snapshotHtml || '', photoAssets)
      fs.writeFileSync(path.join(jobDir, 'snapshot.html'), snapshot, { flag: 'wx' })
    }
    saveJson(JOBS_STORE, next)
  } catch (err) {
    if (owned) {
      try { removeArchiveDirectory(job) } catch (cleanupError) { console.warn('[print] 未完成的归档清理失败', cleanupError) }
    }
    throw err
  }
  if (job.status === 'ok' && usedAssets) require('./asset-reminder.cjs').record(usedAssets)
  const retentionCleanup = { evicted: evicted.length, removedArchives: 0, retainedArchives: 0, backupUpdated: null }
  if (evicted.length) {
    retentionCleanup.backupUpdated = syncBackup()
    if (retentionCleanup.backupUpdated) {
      for (const oldJob of evicted) {
        if (!oldJob.snapshot) continue
        if (next.some(item => item.id === oldJob.id || item.snapshot === oldJob.snapshot)) {
          retentionCleanup.retainedArchives++
          continue
        }
        try {
          if (removeArchiveDirectory(oldJob)) retentionCleanup.removedArchives++
        } catch {
          retentionCleanup.retainedArchives++
        }
      }
    } else retentionCleanup.retainedArchives = evicted.filter(item => item.snapshot).length
  }
  return { ...job, retentionCleanup }
}

function rowDigest(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

// 早期记录仅有 [人员 ID, 名单摘要]。版本 1 每面保存 [版式, 照片]，版本 2 追加可见字段摘要。
const validDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const validSide = (side, version) => Array.isArray(side) && validDigest(side[0]) &&
  (side[1] === null || validDigest(side[1])) &&
  (version === 1 ? side.length === 2 : side.length === 3 && validDigest(side[2]))
function readHistoryRows(job) {
  if (!job?.scopeDigest || !job.snapshot) throw new Error('缺少人员范围存档，请手动选择打印行')
  const file = path.join(archiveDirectoryForJob(job), 'scope.json')
  if (!fs.lstatSync(file).isFile()) throw new Error('历史范围文件异常')
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
  const version = job.contentVersion ?? 0
  const length = version ? (job.duplex ? 4 : 3) : 2
  if (![0, 1, 2].includes(version) || !Array.isArray(saved) || saved.length !== job.recordCount || rowDigest(saved) !== job.scopeDigest ||
      saved.some(row => !Array.isArray(row) || row.length !== length || typeof row[0] !== 'string' ||
        !row[0] || !validDigest(row[1]) || !row.slice(2).every(side => validSide(side, version))) ||
      new Map(saved).size !== saved.length) throw new Error('历史人员范围校验失败')
  return saved
}

// 先捕获出片时的人员与素材。成功、取消和失败都从同一份数据生成历史。
function outputRecord(mode, built, params) {
  return {
    mode, templateId:String(params.templateId), templateName:built.templateName,
    datasetId:String(params.datasetId), datasetName:built.datasetName,
    recordCount:built.recordCount, totalRows:built.scope.total, partial:built.scope.partial,
    selection:built.selection, selectionIds:built.selectionIds, historyRows:built.historyRows,
    usedAssets:built.usedAssets, snapshotHtml:built.snapshotHtml, photoAssets:built.photoAssets,
    ...(mode === 'pdf' && { duplex:built.duplex, groupBy:params.groupBy }),
    ...(mode === 'print' && { duplex:built.duplex, trial:params.trial, printOffset:params.printOffset }),
  }
}

function listJobs() {
  return loadJson(JOBS_STORE, { expect: 'array' }) || []
}

/**
 * 留痕记录里的快照相对路径 → 绝对路径（不存在即抛错）。
 * 路径必须过守卫：snapshot 来自可被手工编辑的 JSON，`../` 会读到数据目录外的文件，
 * 且该路径会直接交给 BrowserWindow 渲染。
 */
function snapshotInfo(jobId) {
  const job = listJobs().find((j) => j.id === String(jobId))
  if (!job) throw new Error(`打印记录已不存在（可能已被删除）`)
  if (!job.snapshot) throw new Error('该记录没有归档快照（取消的打印不落盘）')
  const abs = path.join(archiveDirectoryForJob(job), 'snapshot.html')
  const stat = fs.lstatSync(abs, { throwIfNoEntry: false })
  if (!stat) throw new Error('归档快照文件已丢失（可能被手动清理），无法查看')
  if (!stat.isFile()) throw new Error('归档快照文件异常，无法查看')
  return { abs, templateName:job.templateName }
}

function resolveSnapshot(jobId) {
  return snapshotInfo(jobId).abs
}

// 列表页不传大选行数组。重打会按任务 ID 再取经过验证的人员身份。
function readLists() {
  const jobs = listJobs()
  const compact = jobs.map(({selection, selectionIds, ...job}) => ({
    ...job, ...(Array.isArray(selection) && { selectionLength:selection.length }),
    ...(Array.isArray(selectionIds) && { hasSelectionIds:true }),
  }))
  return { compact, summary:[...summarizeOutputs(compact).values()] }
}

function syncBackup() {
  try {
    const index = path.join(DATA_DIR, JOBS_STORE + '.json')
    fs.copyFileSync(index, index + '.bak')
    return true
  } catch { return false }
}

// 一次按 ID 分组，先核对每组全部归档的目录归属。索引写入失败时不动任何归档。
// 文件占用只影响对应任务，失败记录按原顺序保留以便重试。
function deleteJobs(ids) {
  if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== 'string' || !id)) {
    throw Error('请先选择打印记录')
  }
  const groups = new Map(ids.map(id => [id, []]))
  const jobs = listJobs()
  for (const job of jobs) groups.get(job.id)?.push(job)
  const failed = []
  for (const [id, group] of groups) {
    try {
      if (!group.length) throw Error('打印记录已不存在（可能已被删除）')
      group.forEach(archiveDirectoryForJob)
    } catch (err) {
      failed.push({ id, reason:err.message })
      groups.delete(id)
    }
  }
  if (!groups.size) return { deleted:0, failed, backupUpdated:true }
  const remaining = () => jobs.filter(job => !groups.has(job.id))
  saveJson(JOBS_STORE, remaining())
  const planned = groups.size
  for (const [id, group] of groups) {
    try { group.forEach(removeArchiveDirectory) }
    catch (err) {
      groups.delete(id)
      failed.push({ id, reason:'归档清理失败，打印记录已保留，可重试。' + toUserMessage(err, '文件可能被其他程序占用') })
    }
  }
  if (groups.size !== planned) saveJson(JOBS_STORE, remaining())
  return { deleted:groups.size, failed, backupUpdated:syncBackup() }
}

function deleteJob(id) {
  const result = deleteJobs([String(id)])
  if (result.failed.length) throw Error(result.failed[0].reason)
  return { ok:true, archiveRemoved:true, backupUpdated:result.backupUpdated }
}

module.exports = { createJob, outputRecord, listJobs, readLists, deleteJob, deleteJobs, archiveDirectoryForJob,
  readHistoryRows, rowDigest, resolveSnapshot, snapshotInfo, ARCHIVE_ROOT }
