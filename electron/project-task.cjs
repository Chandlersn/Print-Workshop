'use strict'
// Shared by the project editor, background review and Print Center.
// A task stores a rule, never row numbers, people, paths or processed photos.
const { validateCondition, matchesCondition, operators } = require('./variable-fields.cjs')
const { normalizeFormat, normalizeQuality, normalizeOutputDpi } = require('./export-formats.cjs')
const { normalizeRecipe } = require('./photo-processing-pixels.cjs')
const { photoModel } = require('./photo-models.cjs')

const modes = { all:'任一正式出片', pdf:'PDF', images:'逐张图片', print:'提交打印' }
function normalizeTask(task, columns) {
  const value = { datasetId:task.datasetId, templateId:task.templateId }
  if (task.when != null) {
    const { column, op, value:target } = task.when
    if (typeof op !== 'string') throw Error('请选择筛选方式')
    const when = { column, op, value:['empty','filled'].includes(op) ? '' : target }
    validateCondition(when)
    if (columns && !columns.some(c => c.key === column)) throw Error('名单缺少筛选列「' + column + '」')
    value.when = when
  }
  if (task.output != null) {
    const output = task.output
    if (typeof output !== 'object' || Array.isArray(output)) throw Error('项目出片设置无效')
    const mode = output.mode ?? 'all'
    if (typeof mode !== 'string' || !Object.hasOwn(modes, mode)) throw Error('请检查项目的交付方式')
    const dpi = normalizeOutputDpi(output.dpi) ?? 'original'
    const format = normalizeFormat(output.format)
    const quality = normalizeQuality(output.quality, format)
    value.output = { mode, dpi, format, quality }
    if (output.fields != null) {
      const fields = output.fields
      if (!Array.isArray(fields) || fields.length !== 2 || fields[0] === fields[1] ||
          fields.some(f => typeof f !== 'string' || !f.trim())) throw Error('请选择两个不同的图片命名列')
      for (const f of fields) if (columns && !columns.some(c => c.key === f)) throw Error('名单缺少图片命名列「' + f + '」')
      value.output.fields = [...fields]
    }
  }
  if (task.photo != null) {
    if (!task.photo.recipe || typeof task.photo.recipe !== 'object') throw Error('项目照片规则无效')
    value.photo = { recipe:normalizeRecipe(task.photo.recipe), model:photoModel(task.photo.model).id }
  }
  return value
}
function describeRule(when) {
  if (!when) return '全部人员'
  return when.column + ' ' + operators[when.op] + (['empty','filled'].includes(when.op) ? '' : '「' + when.value + '」')
}
function selectTaskRows(task, ds, ids) {
  if (!ds || ds.id !== task.datasetId) throw Error('项目名单已变化，请返回项目重新核对')
  normalizeTask(task, ds.columns)
  if (ids != null && (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length))
    throw Error('项目待办范围为空或重复，请刷新进度')
  const picked = ids && new Set(ids)
  const indexes = []
  ds.rows.forEach((row, i) => {
    if (matchesCondition(task.when, row) && (!picked || picked.has(ds.recordIds[i]))) indexes.push(i)
  })
  if (picked && picked.size !== indexes.length) throw Error('待办人员或筛选结果已变化，请返回项目刷新进度')
  if (!indexes.length) throw Error('没有符合条件的人员，请检查项目筛选')
  return indexes
}
module.exports = { normalizeTask, modes, describeRule, selectTaskRows }
