export function hasOutput(template) {
  return Boolean(template.fieldCount || template.photoCount || template.fixedOnly)
}

// 固定图片没有使用名单字段，联合时留给用户手动勾选。
export function usesRoster(template) {
  return Boolean(template.datasetId && !template.bundleIssue && template.bundleFields?.length)
}

export function jointRosters(templates) {
  const byId = new Map()
  for (const t of templates) {
    if (!usesRoster(t)) continue
    if (!byId.has(t.datasetId)) byId.set(t.datasetId, { id: t.datasetId, name: t.datasetName, templates: [] })
    byId.get(t.datasetId).templates.push(t)
  }
  return [...byId.values()].filter(group => group.templates.length >= 2)
}

export function paperLabel(template) {
  const paper = template.paper
  if (!paper) return ''
  const size = paper.w + ' × ' + paper.h + ' mm'
  if (paper.kind === 'grid') return size + ' · 每页 ' + paper.perPage + ' 人'
  return size + (paper.kind === 'fold' ? ' · 对折' : '')
}

export function fitPreview({ html, page }, width, height) {
  const w = Math.ceil(page.w * 96 / 25.4), h = Math.ceil(page.h * 96 / 25.4)
  return { html, w, h, scale: Math.min(width / w, height / h) }
}

export async function reviewOutput(template, payload) {
  const [validation, photo] = await Promise.all([
    window.printpress.printValidate(payload), window.printpress.printPhotoPreflight(payload),
  ])
  if (validation.issues.some(issue => issue.missing)) throw Error('「' + template.name + '」有缺失或未启用的打印字段。')
  if (!photo.canOutput) throw Error('「' + template.name + '」的照片存在冲突或异常，请先处理。')
  const notes = []
  if (validation.issues.length) notes.push('需核对字段 ' + validation.issues.map(v => v.label || v.key).join('、'))
  if (validation.duplicates?.length) notes.push(validation.duplicates.length + ' 组重复记录')
  if (photo.blankPhotoRows.length || photo.counts.missing) notes.push((photo.blankPhotoRows.length + photo.counts.missing) + ' 人照片留白')
  if (photo.warnings.length) notes.push(photo.warnings.length + ' 人有照片提示')
  return { photo, note: notes.join(' · ') }
}
