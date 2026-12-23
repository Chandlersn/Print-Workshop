'use strict'
const { listProjects } = require('./projects.cjs')
const { listJobs } = require('./print-history.cjs')
const { reprintCandidates } = require('./reprint.cjs')
const { selectTaskRows, normalizeTask } = require('./project-task.cjs')

function counts() {
  return { total:0, done:0, pending:0, changed:0, uncertain:0 }
}
function photoMatches(task, ds) {
  if (!task.photo) return true
  const current = require('./photo-processing.cjs').current(ds.id)
  if (!ds.photoMatchColumn || current?.column !== ds.photoMatchColumn || !current?.enabled) return false
  const actual = normalizeTask({ photo:current }).photo
  return JSON.stringify(actual.recipe) === JSON.stringify(task.photo.recipe) &&
    (!actual.recipe.cutout || actual.model === task.photo.model)
}

// One material = one person on one template. Reuse evidence across projects
// only for the exact same dataset, template, person and requested output mode.
function reviewProject(id) {
  const project = listProjects().find(p => p.id === id)
  if (!project) throw Error('项目已不存在，请刷新后重试')
  const templates = new Map(require('./templates.cjs').listTemplates().map(t => [t.id,t]))
  const jobs = listJobs(), sources = new Map(), people = new Map()
  const total = counts()
  const tasks = project.tasks.map((task, index) => {
    const { datasetId, templateId } = task
    const summary = { datasetId, templateId, ...counts() }
    try {
      const template = templates.get(templateId)
      if (!template) throw Error('模板已删除')
      if (template.datasetId !== datasetId) throw Error('模板已换绑，请重新添加')
      if (template.bundleIssue) throw Error(template.bundleIssue)
      if (!(template.fieldCount || template.photoCount || template.fixedOnly)) throw Error('模板无出片内容')
      if (!sources.has(datasetId)) sources.set(datasetId, require('./dataset.cjs').getDataset(datasetId))
      const ds = sources.get(datasetId)
      const indexes = selectTaskRows(task, ds)
      const photoPending = !photoMatches(task, ds)
      const mode = task.output?.mode || 'all'
      const result = reprintCandidates({ datasetId, templateId, mode }, { ds, jobs, strict:true, indexes })
      const changed = new Set(result.changed), missing = new Set(result.missing), uncertain = new Set(result.uncertain)
      const name = ds.columns.find(c => /姓名|名字|名称/.test(c.key)) || ds.columns[0]
      const roster = people.get(datasetId) || new Map()
      people.set(datasetId, roster)
      for (const i of indexes) {
        const rowId = ds.recordIds[i]
        const status = photoPending ? 'uncertain' : missing.has(rowId) ? 'pending' : changed.has(rowId) ? 'changed'
          : uncertain.has(rowId) ? 'uncertain' : 'done'
        if (!roster.has(rowId)) roster.set(rowId, { datasetId, rowId, rowIndex:i,
          label:String(ds.rows[i][name?.key] ?? '').trim() || '未命名', items:[] })
        roster.get(rowId).items.push({ index, status })
        summary[status]++
        total[status]++
      }
      summary.total = indexes.length
      total.total += indexes.length
      if (result.skipped) summary.skipped = result.skipped
      if (photoPending) summary.photoPending = true
    } catch (error) {
      if (error.maintenance) throw error
      summary.issue = error.message || '核对失败，请刷新'
    }
    return summary
  })
  const rows = Array.from(people.values()).flatMap(roster => [...roster.values()].sort((a,b) => a.rowIndex - b.rowIndex))
  return { id, updatedAt:project.updatedAt, total, tasks, people:rows }
}
module.exports = { reviewProject }
