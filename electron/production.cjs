const fs = require('node:fs')
const path = require('node:path')
const { getTemplate } = require('./templates.cjs')
const domain = require('./print.cjs')
const batch = require('./print-batch.cjs')
const pdfStaging = require('./pdf-staging.cjs')
const { toUserMessage } = require('./user-error.cjs')
const { preparePrintInputs } = require('./print-inputs.cjs')
const { pageSpec, resolveLayout } = require('./render-engine.cjs')
const { paperLayout, duplexAxis } = require('./output-plan.cjs')

function paper(template) {
  const spec = pageSpec(template.pageSize)
  return paperLayout(spec, resolveLayout(template.layout, spec))
}

async function preparePagedOutput(p, mode) {
  const { datasetId, templateId, rows, outputDpi, groupBy, duplex } = p
  const options = { outputDpi, requirePrintableFields: true, forBatches: true,
    printOffset: mode === 'print' ? p.printOffset : undefined }
  if (groupBy !== undefined && (mode !== 'pdf' || !groupBy || typeof groupBy !== 'string' || p.savePath)) {
    throw Error('分组 PDF 需指定分组列和保存文件夹')
  }
  const front = await preparePrintInputs(p, outputDpi)
  let reverse, back, pair
  if (duplex !== undefined) {
    if (!duplex?.backTemplateId || templateId === duplex.backTemplateId || p.trial || groupBy !== undefined) {
      throw Error('双面输出需要单独选择正反面模板')
    }
    const a = getTemplate(templateId), b = getTemplate(duplex.backTemplateId)
    if (a.datasetId !== datasetId || b.datasetId !== datasetId) throw Error('双面模板须关联同一名单')
    const mirror = duplexAxis(paper(a), paper(b), duplex.edge)
    reverse = await preparePrintInputs({ datasetId, rows, templateId: b.id,
      preflightFingerprint: duplex.preflightFingerprint }, outputDpi)
    front.checkInputs()
    back = domain.buildBatchHtml(datasetId, b.id, rows, { ...options, mirror })
    pair = { backTemplateId: b.id, edge: duplex.edge }
  }
  const built = domain.buildBatchHtml(datasetId, templateId, rows, { ...options, back, groupBy })
  const max = p.batchRows ?? (built.photoAssets.length ? 25 : 100)
  const plan = length => domain.planBatches(length, built.layout, max)
  const batches = built.groups
    ? built.groups.flatMap((g, group) => plan(g.rows.length).map(b => ({ ...b, group })))
    : plan(built.recordCount)
  if (pair) {
    built.duplex = pair
    built.templateName += ' + ' + back.templateName + (pair.edge === 'longEdge' ? '（长边双面）' : '（短边双面）')
    batches.forEach(b => { b.pages *= 2 })
    // 正反面可能使用不同原图，避免把正面压缩统计当成合计。
    built.output = built.bake = null
  }
  return { built, batches, checkInputs(final) {
    front.checkInputs(final)
    reverse?.checkInputs(final)
  } }
}

// 只发布已校验的文件。独占创建避免检查重名到实际写入之间覆盖其他任务的文件。
function publishTemplateFiles(staging, parent, files) {
  const saved = []
  try {
    for (const { name, pages } of files) {
      const source = path.join(staging, name)
      for (let n = 1; ; n++) {
        const target = path.join(parent, n === 1 ? name : `${path.basename(name, '.pdf')} (${n}).pdf`)
        try {
          // 临时目录和成品在同一卷。优先链接完整文件，U 盘等不支持硬链接时再独占复制。
          try { fs.linkSync(source, target) }
          catch (err) {
            if (err.code === 'EEXIST') throw err
            fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL)
          }
          saved.push({ path: target, pages })
          break
        } catch (err) {
          if (err.code !== 'EEXIST') throw err
        }
      }
    }
    return saved
  } catch (err) {
    const remaining = []
    for (const file of saved) {
      try { fs.unlinkSync(file.path) } catch (e) { if (e.code !== 'ENOENT') remaining.push(file.path) }
    }
    if (remaining.length) throw Error(`保存失败，以下文件未能撤回，请检查：${remaining.join('、')}。\n${toUserMessage(err)}`)
    throw err
  }
}

// 先在本次独占的临时目录中完成全部渲染，再核对输入并发布。
async function exportGroups({ prepared, batches, savePath, printer, checkInputs, shouldCancel, onProgress, splitByTemplate = false }) {
  const parent = path.resolve(savePath)
  const plans = prepared.groups.map(() => [])
  for (const b of batches) plans[b.group].push(b)
  const names = prepared.groups.map((group, index) => String(index + 1).padStart(3, '0') + '-' + domain.sanitizeFilename(group.name) + '.pdf')
  const stage = pdfStaging.begin(parent, names)
  const staging = stage.dir
  const files = []
  let publishedFiles, bytes = 0, pages = 0
  try {
    for (const [index, name] of names.entries()) {
      if (shouldCancel()) throw batch.canceledError('pdf')
      checkInputs()
      const file = path.join(staging, name)
      onProgress({ phase: splitByTemplate ? 'template' : 'group', index: index + 1, total: plans.length, name })
      const plan = plans[index]
      const result = plan.length === 1
        ? await batch.exportPdfSingle({ printer, html: prepared.renderBatch(plan[0]), savePath: file, staged: true,
          pages: plan[0].pages, beforePublish: () => checkInputs() })
        : await batch.exportPdfBatched({ printer, prepared, checkInputs, shouldCancel, batches: plan, savePath: file, staged: true })
      bytes += result.bytes
      pages += result.pages
      files.push({ name, pages: result.pages })
    }
    if (shouldCancel()) throw batch.canceledError('pdf')
    checkInputs(true)
    if (splitByTemplate) {
      const saved = publishTemplateFiles(staging, parent, files)
      publishedFiles = { ok: true, path: parent, files: saved, pages, bytes, batches: batches.length }
      onProgress({ phase: 'publish' })
      return publishedFiles
    }
    const target = path.join(parent, '分组PDF-' + Date.now() + '-' + staging.slice(-6))
    fs.renameSync(staging, target)
    onProgress({ phase: 'publish' })
    return { ok: true, path: target, groupCount: plans.length, pages, bytes, batches: batches.length }
  } finally {
    const warning = pdfStaging.finish(stage)
    if (warning && publishedFiles) publishedFiles.cleanupWarning = '成品已保存，' + warning
  }
}

module.exports = { preparePagedOutput, exportGroups }
