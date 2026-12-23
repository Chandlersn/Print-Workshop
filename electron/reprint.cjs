'use strict'
const dataset = require('./dataset.cjs')
const templates = require('./templates.cjs')
const reprintContent = require('./reprint-content.cjs')
const { listJobs, readHistoryRows, rowDigest } = require('./print-history.cjs')

// 每人只与本次选定的历史记录比较。双面任务按原任务补打时同时检查正反面。
function compareRows(ds, previous, templateId, backId, included) {
  const missing = [], changed = [], dataOnly = [], uncertain = [], indexes = []
  const reasons = { roster:[], photo:[], layout:[] }
  let legacy = 0, legacyFields = 0
  ds.recordIds.forEach((id, i) => {
    if (included && !included.has(id)) return
    const row = previous.get(id)
    if (!row) missing.push(id)
    else if (!row[1]) uncertain.push(id)
    else if (row[2]) {
      indexes.push(i)
      if (row[2].length === 2) legacyFields++
    }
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
    // 旧记录没有各面的可见字段摘要，仍按整行核对，避免漏掉应补打的人员。
    const text = row[2]?.length === 3 ? differs(2) : roster
    if (row[2]) n++
    if (text && roster) reasons.roster.push(id)
    if (photo) reasons.photo.push(id)
    if (layout) reasons.layout.push(id)
    if (text || layout || photo) changed.push(id)
    else if (roster) dataOnly.push(id)
  })
  return { missing, changed, uncertain, ...(legacy && { legacy }),
    ...(legacyFields && { legacyFields }), ...(dataOnly.length && { dataOnly }),
    ...((reasons.photo.length || reasons.layout.length) && { reasons }) }
}

function historyScope(id, changesOnly, allowLegacy = false, withDetails = false) {
  const job = listJobs().find(item => item.id === id)
  if (allowLegacy && !changesOnly && job && !job.scopeDigest) return job.selectionIds || null
  const saved = readHistoryRows(job)
  if (!changesOnly) return saved.map(([key]) => key)
  const ds = dataset.getDataset(job.datasetId)
  const previous = new Map(saved.map(row => [row[0], row]))
  const { changed, missing, dataOnly = [] } = compareRows(ds, previous, job.templateId, job.duplex?.backTemplateId)
  let selectionIds = changed
  if (!job.partial && missing.length) {
    const include = new Set([...changed, ...missing])
    selectionIds = ds.recordIds.filter(key => include.has(key))
  }
  return withDetails ? { selectionIds, dataOnly } : selectionIds
}

// 从新到旧按人员合并部分任务，避免一次补打覆盖先前整批的记录。
function reprintCandidates({ datasetId, templateId, mode }, { ds = dataset.getDataset(datasetId), jobs = listJobs(), strict = false, indexes } = {}) {
  if (templates.getTemplate(templateId).datasetId !== ds.id) throw Error('模板关联的名单已变化')
  if (!['print', 'pdf', 'images', 'all'].includes(mode)) throw Error('请选择需要核对的出片方式')
  const current = new Set(indexes ? indexes.map(i => ds.recordIds[i]) : ds.recordIds), previous = new Map()
  let checked = 0, skipped = 0
  for (const job of jobs) {
    if (job.datasetId !== ds.id || job.trial || (mode !== 'all' && mode !== job.mode) ||
        (job.templateId !== templateId && job.duplex?.backTemplateId !== templateId)) continue
    if (job.status !== 'ok' && !(job.mode === 'images' && job.completedCount > 0)) continue
    let saved
    try {
      // 取消的逐张导出保留了人员 ID 和已完成数，没有可比较的行摘要。
      saved = job.status === 'canceled' ? job.selectionIds.map(id => [id, null]) : readHistoryRows(job)
      if (job.status !== 'ok') saved = saved.slice(0, job.completedCount)
    } catch {
      skipped++
      // An unreadable archive can mask newer output for any person not yet
      // resolved. Never count those as delivered or silently queue duplicates.
      if (strict) {
        for (const id of current) if (!previous.has(id)) previous.set(id, [id, null])
        break
      }
      continue
    }
    for (const [id, digest, front, back] of saved) {
      const side = job.templateId === templateId ? front : back
      const comparable = job.status === 'ok' && (!strict || side?.length === 3)
      if (current.has(id) && !previous.has(id)) previous.set(id, [id, comparable ? digest : null, side])
    }
    checked++
    if (previous.size === current.size) break
  }
  return { ...compareRows(ds, previous, templateId, null, current), checked, skipped }
}

module.exports = { historyScope, reprintCandidates }
