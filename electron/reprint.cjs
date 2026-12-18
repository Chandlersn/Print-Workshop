'use strict'
const dataset = require('./dataset.cjs')
const templates = require('./templates.cjs')
const reprintContent = require('./reprint-content.cjs')
const { listJobs, readHistoryRows, rowDigest } = require('./print-history.cjs')

// 每人只与本次选定的历史记录比较。双面任务按原任务补打时同时检查正反面。
function compareRows(ds, previous, templateId, backId) {
  const missing = [], changed = [], uncertain = [], indexes = []
  const reasons = { roster:[], photo:[], layout:[] }
  let legacy = 0
  ds.recordIds.forEach((id, i) => {
    const row = previous.get(id)
    if (!row) missing.push(id)
    else if (!row[1]) uncertain.push(id)
    else if (row[2]) indexes.push(i)
    else legacy++
  })
  const front = indexes.length ? reprintContent.current(ds, templates.getTemplate(templateId), indexes) : []
  const back = indexes.length && backId ? reprintContent.current(ds, templates.getTemplate(backId), indexes) : null
  let n = 0
  ds.recordIds.forEach((id, i) => {
    const row = previous.get(id)
    if (!row?.[1]) return
    const roster = row[1] !== rowDigest(ds.rows[i])
    const differs = key => row[2][key] !== front[n][key] || (back && row[3][key] !== back[n][key])
    const layout = row[2] && differs(0), photo = row[2] && differs(1)
    if (row[2]) n++
    if (roster) reasons.roster.push(id)
    if (photo) reasons.photo.push(id)
    if (layout) reasons.layout.push(id)
    if (roster || layout || photo) changed.push(id)
  })
  return { missing, changed, uncertain, ...(legacy && { legacy }),
    ...((reasons.photo.length || reasons.layout.length) && { reasons }) }
}

function historyScope(id, changesOnly, allowLegacy = false) {
  const job = listJobs().find(item => item.id === id)
  if (allowLegacy && !changesOnly && job && !job.scopeDigest) return job.selectionIds || null
  const saved = readHistoryRows(job)
  if (!changesOnly) return saved.map(([key]) => key)
  const ds = dataset.getDataset(job.datasetId)
  const previous = new Map(saved.map(row => [row[0], row]))
  const { changed, missing } = compareRows(ds, previous, job.templateId, job.duplex?.backTemplateId)
  if (job.partial) return changed
  const include = new Set([...changed, ...missing])
  return ds.recordIds.filter(key => include.has(key))
}

// 从新到旧按人员合并部分任务，避免一次补打覆盖先前整批的记录。
function reprintCandidates({ datasetId, templateId, mode }) {
  const ds = dataset.getDataset(datasetId)
  if (templates.getTemplate(templateId).datasetId !== ds.id) throw Error('模板关联的名单已变化')
  if (!['print', 'pdf', 'images', 'all'].includes(mode)) throw Error('请选择需要核对的出片方式')
  const current = new Set(ds.recordIds), previous = new Map()
  let checked = 0, skipped = 0
  for (const job of listJobs()) {
    if (job.datasetId !== ds.id || job.trial || (mode !== 'all' && mode !== job.mode) ||
        (job.templateId !== templateId && job.duplex?.backTemplateId !== templateId)) continue
    if (job.status !== 'ok' && !(job.mode === 'images' && job.completedCount > 0)) continue
    let saved
    try {
      // 取消的逐张导出保留了人员 ID 和已完成数，没有可比较的行摘要。
      saved = job.status === 'canceled' ? job.selectionIds.map(id => [id, null]) : readHistoryRows(job)
      if (job.status !== 'ok') saved = saved.slice(0, job.completedCount)
    } catch { skipped++; continue }
    for (const [id, digest, front, back] of saved) {
      if (current.has(id) && !previous.has(id)) previous.set(id, [id, job.status === 'ok' ? digest : null,
        job.templateId === templateId ? front : back])
    }
    checked++
    if (previous.size === current.size) break
  }
  return { ...compareRows(ds, previous, templateId), checked, skipped }
}

module.exports = { historyScope, reprintCandidates }
