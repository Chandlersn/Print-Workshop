const dataset = require('./dataset.cjs')
const { randomUUID } = require('node:crypto')
const templates = require('./templates.cjs')
const domain = require('./print.cjs')
const { preparePrintInputs } = require('./print-inputs.cjs')
const batch = require('./print-batch.cjs')
const { exportGroups } = require('./production.cjs')
const { matchesCondition, validateCondition } = require('./variable-fields.cjs')

// 同一份名单按模板顺序整纸出片。每个模板独立渲染，允许不同纸型、拼版和套打模式。
async function exportBundle(p, ctx, task, onProgress) {
  const ds = dataset.getDataset(String(p.datasetId))
  const parts = p.templateParts
  if (!Array.isArray(parts) || parts.length < 2 || new Set(parts.map(item => item?.templateId)).size !== parts.length ||
      !parts.some(item => item?.templateId === p.templateId)) throw Error('联合输出请选择当前模板和同一名单的其他模板')
  const selected = domain.resolveScope(ds, { rows: p.rows }).rowIndexes || ds.rows.map((_, i) => i)
  const covered = new Set()
  const groups = []
  const batches = []
  for (const [index, part] of parts.entries()) {
    if (task.canceled) throw batch.canceledError('pdf')
    const tpl = templates.getTemplate(part?.templateId)
    if (tpl.datasetId !== ds.id) throw Error('联合输出的模板必须关联同一名单')
    validateCondition(part.when, ds.columns)
    const rows = selected.filter(i => matchesCondition(part.when, ds.rows[i]))
    if (!rows.length) throw Error(`「${tpl.name}」没有符合条件的人员，请检查条件或移除该模板`)
    if (!part.preflightFingerprint || !Array.isArray(part.recordIds) || part.recordIds.length !== rows.length ||
        rows.some((row, i) => part.recordIds[i] !== ds.recordIds[row])) throw Error('联合输出范围已变化，请重新预检')
    rows.forEach(i => covered.add(i))
    const { checkInputs } = await preparePrintInputs({ datasetId: ds.id, templateId: tpl.id, rows,
      preflightFingerprint: part.preflightFingerprint }, p.outputDpi)
    const built = domain.buildBatchHtml(ds.id, tpl.id, rows, { outputDpi: p.outputDpi, requirePrintableFields: true, forBatches: true })
    groups.push({ built, checkInputs, templateId: tpl.id })
    const plan = domain.planBatches(rows.length, built.layout, p.batchRows ?? (built.photoAssets.length ? 25 : 100))
    for (const b of plan) batches.push({ ...b, group: index })
  }
  if (task.canceled) throw batch.canceledError('pdf')
  let savePath = p.splitByTemplate ? String(p.outputDir || '').trim() : p.savePath && String(p.savePath)
  if (!savePath && p.splitByTemplate) {
    const picked = await ctx.dialog.openDirectory({ title: '选择保存文件夹（每个模板一份 PDF）', properties: ['openDirectory', 'createDirectory'] })
    if (picked.canceled || !picked.filePaths?.[0]) return { canceled: true }
    savePath = picked.filePaths[0]
  } else if (!savePath) {
    const result = await ctx.dialog.saveFile({ title: '联合导出 PDF',
      defaultPath: domain.sanitizeFilename(ds.name) + '-联合输出.pdf', filters: [{ name: 'PDF', extensions: ['pdf'] }] })
    if (result.canceled || !result.filePath) return { canceled: true }
    savePath = result.filePath
  }
  const checkInputs = final => groups.forEach(group => group.checkInputs(final))
  const prepared = { renderBatch: b => groups[b.group].built.renderBatch(b) }
  // 各模板单独归档，名单统计按整个联合任务计一次。
  const bundle = { id: randomUUID(), covered: covered.size, copies: groups.reduce((n, g) => n + g.built.recordCount, 0) }
  let warning = ''
  function archive(status, detail) {
    for (const [index, { built, templateId }] of groups.entries()) {
      try {
        domain.createJob({
          templateId, templateName: `${built.templateName}（联出 ${index+1}/${groups.length}）`,
          datasetId: ds.id, datasetName: ds.name, mode: 'pdf', bundle, recordCount: built.recordCount,
          totalRows: ds.rows.length, partial: built.scope.partial, selection: built.selection, selectionIds: built.selectionIds,
          historyRows: built.historyRows, usedAssets: built.usedAssets, snapshotHtml: built.snapshotHtml,
          photoAssets: built.photoAssets, status, detail: Array.isArray(detail) ? detail[index] : detail,
        })
      } catch { warning = '联合 PDF 已导出，但部分打印记录未保存。' }
    }
  }
  let result
  try {
    const options = { prepared, checkInputs, batches, printer: ctx.printer, savePath,
      shouldCancel: () => task.canceled, onProgress }
    if (p.splitByTemplate) {
      prepared.groups = groups.map(({ built }) => ({ name: built.templateName }))
      result = await exportGroups({ ...options, splitByTemplate: true })
    } else {
      result = await batch.exportPdfBatched(options)
    }
  } catch (err) {
    archive(err.canceled ? 'canceled' : 'failed', String(err.message || err))
    throw err
  }
  archive('ok', result.files
    ? result.files.map(file => `按模板分开 · ${file.pages} 页 · ${file.path}`)
    : `联合 PDF · ${result.pages} 页 · ${savePath}`)
  if (domain.shouldMarkPrinted(domain.scopeInfo([...covered], ds.rows.length))) {
    try { dataset.markPrinted(ds.id, 'pdf') } catch { warning += '联合 PDF 已导出，但名单状态未保存。' }
  }
  return { ...result, templateCount: groups.length, covered: covered.size, recordWarning: warning + (result.cleanupWarning || '') }
}
module.exports = { exportBundle }
