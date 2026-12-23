'use strict'
const crypto = require('node:crypto')
const engine = require('./render-engine.cjs')
const individual = require('./record-designs.cjs')
const { loadJson } = require('./store.cjs')
const { matchesCondition, qrPayload } = require('./variable-fields.cjs')
const { usesFit, fitText } = require('./field-fit.cjs')
const { fieldDirection } = require('./field-text.cjs')

// 出片和事后核对共用同一套匹配规则。核对时只需内容寻址的素材 ID，无需再次解码和校验图片。
function inputs(ds, tpl, rows, indexes, identityOnly = false) {
  const doc = engine.resolveTemplateDesign(tpl)
  const variants = individual.forRows(ds, tpl, indexes)
  const variable = layer => layer.variable && layer.visible && !layer.editorOnly
  const columns = [...new Set([doc, ...[...variants.values()].map(v => v.design)]
    .flatMap(design => (design?.layers || []).filter(variable).map(l => l.bindColumn)))]
  const needsPhoto = new Set(columns.length ? indexes.filter(i =>
    (variants.get(ds.recordIds[i])?.design || doc)?.layers.some(variable)) : [])
  const photos = require('./photo-library.cjs').prepareRows(ds.id, columns, rows, indexes,
    { templateId:tpl.id, needsPhoto, identityOnly, sourceDataset:ds })
  if (variants.size && photos.overrides.size) {
    const byId = new Map()
    for (const item of loadJson('photo-overrides', { expect:'array' }) || []) {
      if (item.datasetId !== ds.id || item.templateId !== tpl.id || !variants.has(item.rowId)) continue
      if (!byId.has(item.rowId)) byId.set(item.rowId, [])
      byId.get(item.rowId).push(item)
    }
    for (const i of indexes) {
      const id = ds.recordIds[i], row = ds.rows[i], variant = variants.get(id)
      if (variant && photos.overrides.has(row)) photos.overrides.set(row,
        individual.filteredPhotoStyles(variant.entry, photos.overrides.get(row), byId.get(id) || []))
    }
  }
  return { doc, variants, photoColumns:columns, needsPhoto, photos }
}

function digest(value) {
  const json = JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key,item[key]])) : item)
  return crypto.createHash('sha256').update(json).digest('hex')
}

// 对齐渲染器逐个字段取值。只比较条件判断后的内容，条件列本身不一定印在纸上。
// 横排适配会归一化空白，竖排仍按原文字形渲染。无需重新生成二维码图像。
function fieldDigest(fields, row) {
  return digest(fields.map(field => {
    if (!matchesCondition(field.when, row)) return ''
    const value = row[field.column || field.key]
    if (field.kind === 'qr') return qrPayload(field, value)
    if (usesFit(field) && fieldDirection(field) === 'horizontal') return fitText(value)
    return String(value ?? '')
  }))
}

// 只保存摘要，排除模板名称、更新时间、编辑参考线和字段显示名等非出片信息。
function fingerprints(ds, tpl, indexes, { doc, variants, photos, needsPhoto }) {
  const spec = engine.pageSpec(tpl.pageSize)
  const layout = engine.resolveLayout(tpl.layout, spec)
  const fields = (tpl.fields || []).filter(f => f.column || f.key)
  const format = digest([spec.w, spec.h, layout, !!tpl.overprint,
    (tpl.fields || []).map(({ label, ...field }) => field)])
  const shared = digest([format, tpl.backgroundDesign || tpl.background || null])
  const visible = design => (design?.layers || []).filter(layer => layer.variable && layer.visible && !layer.editorOnly)
  const frames = visible(doc)
  return indexes.map(i => {
    const row = ds.rows[i], variant = variants.get(ds.recordIds[i])
    const page = variant ? digest([format, variant.entry.designRef]) : shared
    const text = fieldDigest(fields, row)
    if (!needsPhoto.has(i)) return [page, null, text]
    const values = photos.byRecord.get(row), styles = photos.overrides.get(row)
    const photo = (variant ? visible(variant.design) : frames).map(layer =>
      [layer.id, values?.[layer.bindColumn] || null, styles?.[layer.id] || null])
    return [page, digest(photo), text]
  })
}

function current(ds, tpl, indexes) {
  if (tpl.datasetId !== ds.id) throw Error('模板关联的名单已变化')
  const rows = indexes.map(i => ds.rows[i])
  return fingerprints(ds, tpl, indexes, inputs(ds, tpl, rows, indexes, true))
}

module.exports = { inputs, fingerprints, current }
