/**
 * 打印领域层：出口校验（空值 / 疑似占位 / 超宽 / 重复行报告，只提示不拦截）、批量 HTML 组装、
 * 打印任务留痕与归档（按月分目录，快照可回看）。
 *
 * 校验分层（承袭源项目原则）：字段目录数据驱动 → 画布半透明提示 →
 * 【本层】打印前空值报告（前端弹窗，可中断可放行）→ 渲染时空值留白兜底。
 *
 * 出片范围（不变量「留痕必全，状态只认全量」）：
 * - 范围可为全量，也可为行级勾选（rows = 0 基索引集合，基于数据集全量行序）；
 * - 无论范围大小，每一次出片都留痕（createJob 记录 scope）；
 * - 但数据集级「已打」状态只由全量出片回写——判定依据 scope.partial，回写动作在 ipc 层。
 */
const path = require('path')
const fs = require('fs')
const crypto = require('crypto')
const { loadJson, saveJson, resolveInsideDataDir } = require('./store.cjs')
const { toUserMessage } = require('./user-error.cjs')
const dataset = require('./dataset.cjs')
const templates = require('./templates.cjs')
const renderEngine = require('./render-engine.cjs')
const { paperLayout, groupRows } = require('./output-plan.cjs')
const { estimatePdfBytes, planDerivatives, OUTPUT_DPI_VALUES } = require('./output-dpi.cjs')
const { isPlaceholder } = require('./placeholder.cjs')
const { normalizeFormat, normalizeQuality } = require('./export-formats.cjs')
const { fitField, usesFit } = require('./field-fit.cjs')
const { fieldDirection, graphemes } = require('./field-text.cjs')

const DATA_DIR = process.env.PRINTPRESS_DATA_DIR
const ARCHIVE_ROOT = path.join(DATA_DIR, 'archive')
const JOBS_STORE = 'print-jobs'

function isEmpty(v) {
  return v === null || v === undefined || String(v).trim() === ''
}

/**
 * 预检辅助：估算单行文字渲染宽度（mm）。
 * CJK 及全角字符记 1em，其余（ASCII/半角）记 0.55em；1pt = 25.4/72 mm。
 * 只求「明显超宽」的粗判（字数 × 字号 vs 可用宽度），不做像素级度量——
 * 渲染层 .pf 是 nowrap，超宽即横向溢出被 overflow:hidden 裁掉，宁多报勿漏报。
 */
function estimateTextWidthMm(text, fontSizePt) {
  let em = 0
  for (const ch of String(text ?? '')) em += ch.charCodeAt(0) > 0xff ? 1 : 0.55
  return em * (Number(fontSizePt) || 12) * 25.4 / 72
}

/**
 * 字段锚点处的可用宽度（mm）：按对齐方式从 x% 推算（居中取两侧较窄一边的两倍）。
 *
 * 两道防线：
 * - Math.max(0, pct) 挡住越界坐标算出的负宽度（负数会让任何非空值都判超宽）
 * - 5mm 下限挡住 pct=0（贴边字段）。下限只作数值兜底，不是给坏布局放行：
 *   真正贴边的模板在 saveTemplate 就已被validateLayout 拦下，不会到打印这一步。
 */
const MIN_USABLE_MM = 5

function usableWidthMm(f, containerWmm) {
  const x = Number(f.x) || 0
  const align = f.align || 'center'
  const pct = align === 'center' ? Math.min(x, 100 - x) * 2 : (align === 'right' ? x : 100 - x)
  const mm = containerWmm * Math.max(0, pct) / 100
  return Math.max(MIN_USABLE_MM, mm)
}

/** 行摘要（重复行提示用）：前 3 个非空列值拼接 */
function rowPreviewOf(ds, row) {
  const vals = (ds.columns || []).map((c) => String(row[c.key] ?? '').trim()).filter(Boolean).slice(0, 3)
  return vals.join(' · ') || '（空行）'
}

/** 规范化行级选择：去重、越界丢弃、按原行序升序——打印顺序跟随名单顺序，而非勾选顺序 */
function normalizeSelection(selection, total) {
  const indexes = selection.map(value => {
    if (typeof value === 'number') return value
    if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Number(value)
    throw new Error('打印范围包含无效行号，请传入从 0 开始的行号数组')
  })
  return [...new Set(indexes)]
    .filter((i) => Number.isInteger(i) && i >= 0 && i < total)
    .sort((a, b) => a - b)
}

/**
 * 出片范围解析：rows 为行级勾选索引集合（null / 缺省 = 全量）。
 * range 为分批导出的行区间 { from, to }（0 基，[from, to)）——S1.3-b 按整纸
 * 切批后逐批渲染用。返回 { rows, selection, batch, rowIndexes }：
 * - selection 保持整次出片的口径（留痕与「已打」回写判定不能被单批次
 *   歪曲：一批 100 行不能把全量导出误判成部分出片）
 * - rowIndexes 为本次实际出行在数据集里的行号（照片未匹配报错定位用；
 *   非分批路径下它就是 selection，行为与以前逐字一致）
 */
function resolveScope(ds, { rows, range } = {}) {
  const clipRange = (n) => {
    const rawFrom = range && Number.isFinite(range.from) ? Math.floor(range.from) : 0
    const rawTo = range && Number.isFinite(range.to) ? Math.floor(range.to) : n
    const from = Math.max(0, Math.min(rawFrom, n))
    const to = Math.max(from, Math.min(rawTo, n))
    return { from, to }
  }
  if (rows != null) {
    if (!Array.isArray(rows)) throw new Error('打印范围必须是行号数组')
    const selection = normalizeSelection(rows, ds.rows.length)
    if (!selection.length) throw new Error('请至少勾选一行再出片')
    if (range) {
      const { from, to } = clipRange(selection.length)
      const indexes = selection.slice(from, to)
      if (!indexes.length) throw new Error('分批区间为空：没有可出片的行')
      return { rows: indexes.map((i) => ds.rows[i]), selection, batch: { from, to, size: to - from }, rowIndexes: indexes }
    }
    return { rows: selection.map((i) => ds.rows[i]), selection, rowIndexes: selection }
  }
  if (range) {
    const { from, to } = clipRange(ds.rows.length)
    const indexes = []
    for (let i = from; i < to; i++) indexes.push(i)
    if (!indexes.length) throw new Error('分批区间为空：没有可出片的行')
    return { rows: indexes.map((i) => ds.rows[i]), selection: null, batch: { from, to, size: to - from }, rowIndexes: indexes }
  }
  return { rows: ds.rows, selection: null, rowIndexes: null }
}

/** Full selected-scope photo check shared by the page and both output paths. */
async function photoPreflight(datasetId, templateId, rows, { previewEstimates = false } = {}) {
  const ds = dataset.getDataset(String(datasetId))
  const tpl = templates.getTemplate(String(templateId))
  const scope = resolveScope(ds, { rows })
  const design = renderEngine.resolveTemplateDesign(tpl)
  const indexes = scope.rowIndexes || ds.rows.map((_, index) => index)
  const recordDesigns = require('./record-designs.cjs').forRows(ds, tpl, indexes)
  const photoLayersOf = doc => (doc?.layers || []).filter(layer => layer.variable && layer.visible && !layer.editorOnly)
  const sharedLayers = photoLayersOf(design)
  const individualLayers = new Map()
  const photoIndexes = []
  let photoLayerCount = 0, photoFrameCount = 0
  for (const index of indexes) {
    const individual = recordDesigns.get(ds.recordIds[index])
    const layers = individual?.design ? photoLayersOf(individual.design) : sharedLayers
    if (individual?.design) individualLayers.set(index, layers)
    if (layers.length) photoIndexes.push(index)
    photoLayerCount = Math.max(photoLayerCount, layers.length)
    photoFrameCount += layers.length
  }
  const spec = renderEngine.pageSpec(tpl.pageSize)
  const layout = renderEngine.resolveLayout(tpl.layout, spec)
  // 只在这次预检内复用哈希核验过的原图与处理图尺寸，下一次仍重新检查原件。
  const geometry = new Map()
  const photo = sharedLayers.length || photoIndexes.length
    ? await require('./photo-library.cjs').preflightRows(ds, photoIndexes, geometry)
    : { column: null, enabled: false, total: indexes.length,
      counts: { matched: 0, empty: 0, missing: 0, ambiguous: 0, invalid: 0, broken: 0 },
      results: [], bindingRevision: null }
  const selectionFingerprint = crypto.createHash('sha256').update(JSON.stringify({
    datasetId: ds.id, indexes, recordIds: indexes.map(index => ds.recordIds?.[index]),
    rows: indexes.map(index => ds.rows[index]), photoMatchColumn: ds.photoMatchColumn,
  })).digest('hex')
  const templateRevision = crypto.createHash('sha256').update(JSON.stringify(tpl)).digest('hex')
  const overrideRevision = crypto.createHash('sha256').update(require('./photo-overrides.cjs').revisionFor(ds.id, tpl.id, indexes.map(index => ds.recordIds?.[index])) + require('./record-designs.cjs').revisionFor(ds.id, tpl.id, indexes.map(index => ds.recordIds?.[index]))).digest('hex')
  const fingerprint = crypto.createHash('sha256').update(JSON.stringify({
    selectionFingerprint, templateRevision, bindingRevision: photo.bindingRevision, overrideRevision,
  })).digest('hex')
  const issues = photo.results.filter(item => !['matched', 'empty'].includes(item.status))
    .map(item => ({ ...item, rowId: ds.recordIds?.[item.rowIndex] || null,
      ...(item.reason ? { reason: toUserMessage(item.reason) } : {}) }))
  const warnings = [], processingDetails = require('./photo-processing.cjs').details(ds)
  const processed = require('./photo-processing.cjs').resolver(ds)
  const preflightStyles = require('./photo-overrides.cjs').forRecords(ds, tpl.id, ds.rows, null, photo)
  const byRecord = previewEstimates && sharedLayers.length && !recordDesigns.size ? new Map() : null
  const columns = [...new Set(sharedLayers.map(layer => layer.bindColumn).filter(Boolean))]
  for (const item of photo.results) if (item.status === 'matched') {
    const meta = processingDetails(item.assetId, ds.recordIds[item.rowIndex]), reasons = []
    for (const code of meta.analysis.issues || []) reasons.push(({ 'no-face': '未识别人脸，请检查取景', 'multiple-faces': '检测到多人，请检查取景', 'face-clipped': '人脸可能被裁切', 'subject-clipped': '人物可能超出画面', upscaled: '照片放大较多，请检查清晰度' })[code] || code)
    if (meta.stale) reasons.push('照片更换后旧单张修改已停用')
    const id = processed(item.assetId, ds.recordIds[item.rowIndex])
    if (!geometry.has(id)) geometry.set(id, require('./designs.cjs').assetGeometry(id))
    const size = geometry.get(id)
    if (byRecord) byRecord.set(ds.rows[item.rowIndex], Object.fromEntries(columns.map(key => [key, id])))
    const actualLayers = individualLayers.get(item.rowIndex) || sharedLayers
    const individual = recordDesigns.get(ds.recordIds[item.rowIndex])
    const styles = individual ? require('./record-designs.cjs').filteredPhotoStyles(individual.entry, preflightStyles.get(ds.rows[item.rowIndex])) : preflightStyles.get(ds.rows[item.rowIndex])
    if (actualLayers.some(layer => { const frame = styles?.[layer.id]?.size || layer; return Math.min(size.width / frame.w, size.height / frame.h) * 25.4 < 150 })) reasons.push('输出不足 150 dpi，建议检查清晰度')
    if (reasons.length) warnings.push({ rowIndex: item.rowIndex, rowId: ds.recordIds[item.rowIndex], name: item.name, reasons })
  }
  // 用已核验的照片一次生成各档位统计。切换预览页或 DPI 不重复扫描整份名单。
  let estimates
  if (byRecord) {
    const photos = { byRecord, geometry, overrides:preflightStyles }
    estimates = {}
    for (const dpi of [...OUTPUT_DPI_VALUES, 'original']) {
      const { stats } = planDerivatives({ design, photos, dpi })
      const incomplete = stats.failed > 0 || issues.some(item => item.status !== 'missing')
      estimates[dpi] = outputEstimates(stats, incomplete)
    }
  }
  return {
    ...(estimates && { estimates }),
    selectionFingerprint, templateRevision, bindingRevision: photo.bindingRevision, overrideRevision, fingerprint,
    paper: paperLayout(spec, layout),
    recordCount: indexes.length, pageCount: Math.ceil(indexes.length / (layout.enabled ? layout.perPage : 1)),
    photoLayerCount, photoFrameCount,
    itemSize: layout.enabled ? { w: layout.itemW, h: layout.itemH } : { w: spec.w, h: spec.h },
    blankPhotoRows: photo.enabled ? photo.results.filter(item => item.status === 'empty').map(item => item.rowIndex) : photoIndexes,
    photoEnabled: photo.enabled, photoColumn: photo.column, counts: photo.counts, issues, warnings,
    canOutput: !issues.some(item => ['ambiguous', 'invalid', 'broken'].includes(item.status)),
  }
}

function prepareRecordDesigns(template, ds, indexes, rows, photos, variants, base, options) {
  if (!variants.size) return base
  const outputs = new Map(), byRecord = new Map(), css = [base.css || ''], fonts = new Set(base.fontFamilies || [])
  const photoOverrides = new Map()
  for (const entry of loadJson('photo-overrides', { expect:'array' }) || []) {
    if (entry.datasetId !== ds.id || entry.templateId !== template.id) continue
    if (!photoOverrides.has(entry.rowId)) photoOverrides.set(entry.rowId, [])
    photoOverrides.get(entry.rowId).push(entry)
  }
  for (let i = 0; i < rows.length; i++) {
    const item = variants.get(ds.recordIds[indexes[i]])
    if (!item) continue
    const ref = item.entry.designRef, key = `${ref.id}:${ref.revision}`
    if (!outputs.has(key)) {
      const row = rows[i], values = photos.byRecord.get(row) || {}, ids = [...new Set(Object.values(values).filter(id => typeof id === 'string'))]
      const styles = require('./record-designs.cjs').filteredPhotoStyles(item.entry, photos.overrides?.get(row), photoOverrides.get(item.entry.rowId) || [])
      const ownPhotos = { byRecord:new Map([[row, values]]), assets:ids, geometry:photos.geometry, overrides:new Map([[row, styles]]) }
      const variant = renderEngine.prepareTemplateDesign({ ...template, background:null, backgroundDesign:ref }, ownPhotos, { ...options, classPrefix:`${options.classPrefix || 'print'}-individual-${outputs.size}` })
      outputs.set(key, variant); css.push(variant.css || '')
      for (const family of variant.fontFamilies || []) fonts.add(family)
    }
    byRecord.set(rows[i], outputs.get(key))
  }
  return { ...base, css:css.filter(Boolean).join('\n'), fontFamilies:[...fonts],
    renderInstance:record => { const item = byRecord.get(record) || base; return item.renderInstance ? item.renderInstance(record) : item.html || '' } }
}

async function assertPhotoPreflight(datasetId, templateId, rows, expectedFingerprint) {
  const result = await photoPreflight(datasetId, templateId, rows)
  if (expectedFingerprint && result.fingerprint !== expectedFingerprint) {
    throw new Error('打印预检后名单、模板或照片关联已变化，请重新检查后出片')
  }
  if (!result.canOutput) {
    const issue = result.issues.find(item => ['ambiguous', 'invalid', 'broken'].includes(item.status))
    throw new Error(`第 ${issue.rowIndex + 1} 行照片${{ ambiguous: '同名冲突', invalid: '名称无效', broken: '素材损坏' }[issue.status]}，请处理后再出片`)
  }
  return result
}

/**
 * 按完整物理纸张切批（S1.3-b）。
 *
 * 为什么不能按固定记录数硬切：多联一页 = perPage 条记录，从页中间切开会让
 * 同一条记录裂进两个批次（拼接后花版、漏行）。批边界必须落在页边界上——
 * 批内记录数向上取整到 perPage 的整数倍，尾批取剩余（尾批的零头页是整份
 * 作业的最后一页，不涉及跨批拆分）。
 *
 * @param total 记录数
 * @param layout buildBatchHtml 返回的 layout 摘要（enabled / fold / perPage）
 * @param maxRows 每批目标记录数（默认 100：S1 实测 100 张照片页 ≈ 1.5GB
 *                渲染进程，是 4GB 目标内的安全档；文字作业每批远小于此）
 * @returns [{ start, end, rows, pages, perPage }]，行区间为 [start, end)
 */
function planBatches(total, layout, maxRows = 100) {
  const perPage = layout && layout.enabled ? (layout.fold ? 1 : Math.max(1, Math.floor(layout.perPage) || 1)) : 1
  if (!(total > 0)) return []
  const target = Math.max(1, Math.floor(maxRows) || 100)
  const chunk = Math.max(perPage, Math.ceil(target / perPage) * perPage)
  const batches = []
  for (let start = 0; start < total; start += chunk) {
    const end = Math.min(start + chunk, total)
    batches.push({ start, end, rows: end - start, pages: Math.ceil((end - start) / perPage), perPage })
  }
  return batches
}

/** 范围摘要：selected 为本次出片行数；partial 表示非全量（据此决定是否回写数据集状态） */
function scopeInfo(selection, total) {
  const selected = selection ? selection.length : total
  return { selected, total, partial: Boolean(selection) && selected !== total }
}

/**
 * 是否回写数据集「已打」状态——**单一权威判定**（不变量「留痕必全，状态只认全量」）。
 * 只有全量出片回写；部分出片（行级勾选 / 分组导出）一律不回写，否则
 * 「打了 3 个人」会显示成「整份已打」，侧栏信号失真、用户判断被带偏。
 *
 * selected <= 0 也不回写：空数据集或全被取消勾选时一张都没出，
 * 标成「已打」是凭空多一个成功信号。0 份的留痕照写（历史要能查到这次操作）。
 * selected 缺省（非数字）按全量处理——旧调用方传的是 { partial } 形状。
 */
function shouldMarkPrinted(scope) {
  if (!scope) return true
  if (scope.partial) return false
  const n = Number(scope.selected)
  return Number.isFinite(n) ? n > 0 : true
}

/**
 * 出口校验：出片范围（全量 / 行级勾选）× 模板字段 → 问题清单。
 * 只提示不拦截：空值位置留白打印；疑似占位（值形态规则）单独提示；
 * 超宽文字（估算越界）会被版面裁切；完全重复的行多为误粘贴（同名多份是合法需求，放行权在用户）。
 * 返回 issues 含空值/占位/超宽 > 0 的字段；allEmptyFields 是整列为空的重点提示；
 * duplicates 是内容完全一致的行分组。
 */
const { matchesCondition, qrBox, validateCondition } = require('./variable-fields.cjs')
function validateBatch(datasetId, templateId, rows) {
  const ds = dataset.getDataset(String(datasetId))
  const tpl = templates.getTemplate(String(templateId))
  // column 为权威属性，key 是旧版 UI 的存法（兼容读取）
  const fields = (tpl.fields || []).filter((f) => f.column || f.key)
  const scope = resolveScope(ds, { rows })
  const list = scope.rows
  // 超宽估算的容器宽度：多联为单格宽，单页为整页宽（与渲染引擎 resolveLayout 口径一致）
  const spec = renderEngine.pageSpec(tpl.pageSize)
  const layout = renderEngine.resolveLayout(tpl.layout, spec)
  const containerW = layout.enabled ? layout.itemW : spec.w
  const containerH = layout.enabled ? layout.itemH : spec.h

  const issues = []
  const dsKeys = new Set((ds.columns || []).map((c) => c.key))
  // 未激活打印的列：列还在，但用户已在数据页取消过「印」。
  // 必须当缺失处理——否则模板照常出片，字段位置印出来是空白，
  // 用户拿到手才发现，而界面上一个提示都没有（matchDataset 会说不匹配，
  // 但出片这条路上完全静默）。
  const notPrintable = new Set(
    (ds.columns || []).filter((c) => c.printOn !== true).map((c) => c.key))
  for (const f of fields) {
    validateCondition(f.when, ds.columns)
    const colName = f.column || f.key
    // 字段缺失：模板字段在数据集中不存在（换绑/错配兜底），或已取消「印」，单列报告
    if (!dsKeys.has(colName) || notPrintable.has(colName)) {
      issues.push({
        key: colName,
        label: f.label || colName,
        missing: true,
        // 区分两种缺失：文案不同，用户该做的事也不同（换绑数据集 vs 去数据页点「印」）
        reason: !dsKeys.has(colName) ? 'not-found' : 'not-printable',
        empty: list.length,
        placeholder: 0,
        overlong: 0,
        total: list.length,
      })
      continue
    }
    let empty = 0
    let placeholder = 0
    let overlong = 0
    const cells = [] // 出错单元格坐标（0 基行号 + 列键），供「去补录」直达跳转；上限防 payload 膨胀
    const CELL_CAP = 30
    for (let ri = 0; ri < list.length; ri++) {
      if (!matchesCondition(f.when, list[ri])) continue
      // 行级勾选时行号须回填为「数据集全量行号」，否则「去补录直达」会跳到错误行
      const fullIndex = scope.selection ? scope.selection[ri] : ri
      const v = list[ri][colName]
      if (isEmpty(v)) {
        empty++
        if (cells.length < CELL_CAP) cells.push({ rowIndex: fullIndex, kind: 'empty' })
      } else if (isPlaceholder(v)) {
        placeholder++
        if (cells.length < CELL_CAP) cells.push({ rowIndex: fullIndex, kind: 'placeholder' })
      } else if (f.kind === 'qr' ? qrBox(f, containerW, containerH).overflow
        : usesFit(f) || +f.boxWidth > 0 || +f.boxHeight > 0
        ? fitField(f, v, containerW, containerH).overflow
        : fieldDirection(f) === 'horizontal'
        ? estimateTextWidthMm(v, f.fontSize) > usableWidthMm(f, containerW)
        : graphemes(v).length * (Number(f.fontSize) || 12) * 25.4 / 72 > containerH * Math.max(0, 100 - (Number(f.y) || 0)) / 100
          || (Number(f.fontSize) || 12) * 25.4 / 72 > usableWidthMm(f, containerW)) {
        overlong++
        if (cells.length < CELL_CAP) cells.push({ rowIndex: fullIndex, kind: 'overlong' })
      }
    }
    if (empty > 0 || placeholder > 0 || overlong > 0) {
      issues.push({
        key: colName,
        label: f.label || colName,
        empty,
        placeholder,
        overlong,
        total: list.length,
        cells,
        cellsTotal: empty + placeholder + overlong,
      })
    }
  }

  // 完全相同的行（所有列的值一致）：多为误粘贴 / 重复导入，只提示不拦截。
  // 行号同样回填全量行号；单组展示上限 30 行，超出只报 total。
  const DUP_CAP = 30
  const seen = new Map()
  const duplicates = []
  for (let ri = 0; ri < list.length; ri++) {
    const fullIndex = scope.selection ? scope.selection[ri] : ri
    const sig = JSON.stringify((ds.columns || []).map((c) => list[ri][c.key] ?? ''))
    let g = seen.get(sig)
    if (!g) {
      g = { preview: rowPreviewOf(ds, list[ri]), rowIdx: [], count: 0 }
      seen.set(sig, g)
    }
    g.count++
    if (g.rowIdx.length < DUP_CAP) g.rowIdx.push(fullIndex)
  }
  for (const g of seen.values()) if (g.count > 1) duplicates.push(g)

  return {
    recordCount: list.length,
    totalCount: ds.rows.length,
    filtered: list.length !== ds.rows.length,
    scope: scopeInfo(scope.selection, ds.rows.length),
    fieldCount: fields.length,
    issues,
    allEmptyFields: issues.filter((i) => i.empty === i.total).map((i) => i.label),
    duplicates,
    duplicateTotal: duplicates.reduce((s, g) => s + g.count, 0),
  }
}

/**
 * 出片前预热：把带 `adjust` / `shadow` 的固定图片图层烘成单张 PNG（契约 I-50）。
 *
 * **必须在异步上下文里 await**——它要拉离屏窗口截图，而 `buildBatchHtml` 是同步的。
 * 预跑之后，同步链路里的 `renderEngine.prepareTemplateDesign` 只做缓存命中替换。
 *
 * 这是**设计级**的事（跟有多少行无关），所以整个作业跑一次就够，分批时不必每批都烘。
 * 返回 `{ stats, overrides }`；不烘任何东西时 `stats.baked === 0`。
 */
async function warmBatchBakes(templateId, outputDpi) {
  const tpl = templates.getTemplate(String(templateId))
  if (tpl.overprint === true) return null
  const design = renderEngine.resolveTemplateDesign(tpl)
  if (!design) return null
  try {
    return await require('./output-dpi.cjs').prepareFixedBakes({ design, dpi: outputDpi })
  } catch {
    // 烘焙是优化，不是出片的前置条件：失败只能是「不烘」，绝不能拦住出片
    return null
  }
}

/**
 * 组装批量 HTML（不落盘，供预览 / PDF / 直打共用）；范围由 rows（行级勾选）限定；
 *  range 为分批导出的行区间（S1.3-b），只影响本次渲染的行，不改 selection 口径。
 *
 * `outputDpi` 是出片分辨率（契约 I-49）：照片降到图框需要的像素后再出片。
 * **它只作用于出片用的 `html`**；归档快照 `snapshotHtml` 始终用原件——
 * 归档要能脱离本机逐字节核对，留降采样件等于把「原件保真」换成「出片表征」。
 *
 * `encodeDerivatives` 缺省 true（出片）。预览传 false：只规划、不生成派生件，
 * 整批预估为其他页读取尺寸元数据，不读取所有照片字节，也不为预览生成派生件。
 */
function buildBatchHtml(datasetId, templateId, rows, { range, previewPage, outputDpi, encodeDerivatives, requirePrintableFields, forImages = false, forBatches = false, previewOnly = false, deferEstimate = false, showPaper = false, printOffset, back, mirror, groupBy, previewMirror } = {}) {
  const ds = dataset.getDataset(String(datasetId))
  const savedTemplate = templates.getTemplate(String(templateId))
  // 只有单独请求的屏幕对照预览可以恢复预印纸图案。所有出片和历史快照都用真实墨迹。
  const reference = savedTemplate.overprint === true && previewOnly && showPaper && !forImages && !forBatches
  const tpl = reference ? { ...savedTemplate, overprint: false } : savedTemplate
  if (requirePrintableFields) templates.assertPrintableFields(tpl, ds)
  const spec = renderEngine.pageSpec(tpl.pageSize)
  let scope = resolveScope(ds, { rows, range })
  const fullScope = scope
  // 多联：一页装多条记录，页数 ≠ 记录数，必须分开报，否则预览会按记录数撑高
  const layout = renderEngine.resolveLayout(tpl.layout, spec)
  const fullCount = scope.rows.length
  const perPage = layout.enabled ? layout.perPage : 1
  const fullPages = Math.ceil(fullCount / perPage)
  let shownPage = null
  if (previewPage !== undefined && previewPage !== null) {
    if (!Number.isInteger(previewPage) || previewPage < 0) throw new Error('预览页码必须为非负整数')
    shownPage = Math.min(previewPage, Math.max(0, fullPages - 1))
    if (fullCount) scope = resolveScope(ds, { rows, range: { from: shownPage * perPage, to: (shownPage + 1) * perPage } })
  }
  const list = scope.rows
  if (groupBy !== undefined && !ds.columns.some(c => c.key === groupBy)) throw Error('请选择有效的分组列')
  const groups = groupBy === undefined ? null : groupRows(list, groupBy)
  const side = mirror ? 'back' : back ? 'front' : null
  const renderedIndexes = scope.rowIndexes || list.map((_, index) => index)
  const pageCount = layout.enabled ? Math.ceil(list.length / layout.perPage) : list.length
  const doc = renderEngine.resolveTemplateDesign(tpl)
  const variants = require('./record-designs.cjs').forRows(ds, tpl, renderedIndexes)
  const photoColumns = [...new Set([doc, ...[...variants.values()].map(item => item.design)].flatMap(design => (design?.layers || []).filter(layer => layer.variable && layer.visible && !layer.editorOnly).map(layer => layer.bindColumn)))]
  const needsPhoto = new Set(renderedIndexes.filter(index => (variants.get(ds.recordIds[index])?.design || doc)?.layers.some(layer => layer.variable && layer.visible && !layer.editorOnly)))
  if (tpl.overprint && requirePrintableFields && !needsPhoto.size && !tpl.fields?.some(field => field.column || field.key)) {
    throw new Error('套打没有可输出的内容，请添加名单字段或变量照片，或在模板中取消预印纸套打')
  }
  const photos = require('./photo-library.cjs').prepareRows(ds.id, photoColumns, list, scope.rowIndexes, { templateId: tpl.id, needsPhoto })
  const classPrefix = mirror ? 'print-back' : undefined
  const designOptions = { outputDpi, encodeDerivatives, classPrefix }
  const baseDesign = renderEngine.prepareTemplateDesign(tpl, photos, designOptions)
  const preparedDesign = forImages ? baseDesign : prepareRecordDesigns(tpl, ds, renderedIndexes, list, photos, variants, baseDesign, designOptions)
  // 预览只渲染一页，但预估覆盖用户选定的全部记录。其余页只读尺寸元数据，
  // 不解码或哈希所有照片；出片时仍逐张验证原件。缺失信息时不显示不完整的体积数字。
  let output = preparedDesign.output
  const fullIndexes = fullScope.rowIndexes || fullScope.rows.map((_, index) => index)
  let outputEstimateIncomplete = shownPage === null ? variants.size > 0
    : require('./record-designs.cjs').hasForRows(ds.id, tpl.id, fullIndexes.map(index => ds.recordIds[index]))
  const deferred = previewOnly && deferEstimate && shownPage !== null && photoColumns.length > 0 &&
    !outputEstimateIncomplete && !preparedDesign.bake?.pixels
  if (shownPage !== null && doc && !outputEstimateIncomplete && !deferred) {
    const allPhotos = require('./photo-library.cjs').prepareRows(ds.id, photoColumns, fullScope.rows, fullScope.rowIndexes,
      { estimateOnly: true, knownGeometry: photos.geometry, templateId: tpl.id })
    output = planDerivatives({ design: doc, photos: allPhotos, dpi: outputDpi }).stats
    outputEstimateIncomplete = outputEstimateIncomplete || allPhotos.unresolved > 0 || output.failed > 0
  }
  // 归档快照显式按「原图 + 不烘焙」再准备一次，不复用出片用的那份。
  // 出片档位本来就是「原图」、且没有烘焙件时两者等价，直接复用，不白做一遍。
  const canReuseForArchive = previewOnly || (!variants.size && preparedDesign.output?.dpi == null && !(preparedDesign.bake?.baked > 0))
  const original = { encodeDerivatives:false, bake:false, classPrefix }
  const archiveDesign = canReuseForArchive
    ? preparedDesign
    : prepareRecordDesigns(tpl, ds, renderedIndexes, list, photos, variants,
      renderEngine.prepareTemplateDesign(tpl, photos, { outputDpi:null, ...original }), { outputDpi:null, ...original })
  // 底图输出分辨率：交给界面提示「印出来够不够清」。
  // 成品口径与渲染一致——多联是单格、对折是半页、单页是整张纸。
  const itemW = layout.enabled ? layout.itemW : spec.w
  const itemH = layout.enabled ? layout.itemH : spec.h
  // SVG 的 viewBox 是矢量画板坐标，没有固定的栅格分辨率。
  const bgDpi = (!tpl.overprint && !tpl.backgroundDesign && !tpl.background?.endsWith('.svg') && tpl.bgSize && tpl.bgSize.width > 0 && tpl.bgSize.height > 0 && itemW > 0 && itemH > 0)
    ? {
      // 与模板页一致：取宽、高两轴中较低的有效 dpi，避免拉伸时误报清晰。
      dpi: Math.min(tpl.bgSize.width / (itemW / 25.4), tpl.bgSize.height / (itemH / 25.4)),
      width: tpl.bgSize.width,
      height: tpl.bgSize.height,
      stretched: Math.abs(tpl.bgSize.width / tpl.bgSize.height - itemW / itemH) / (itemW / itemH) > 0.02,
    }
    : null
  // A grid image is one record in its first cell. Keep the original row object
  // for photo bindings and use only that record's own styles for individual designs.
  const baseRenderer = (forImages || forBatches) && renderEngine.prepareHtmlRenderer(tpl, { withToolbar: false, preparedDesign, printOffset, side, mirror })
  // 基于同一份已校验的行对象分页，保留照片绑定。每批只生成该批的正文，归档只做一次。
  function renderBatch({ start, end, group }) {
    const records = groups ? groups[group].rows.slice(start, end).map(i => list[i]) : list.slice(start, end)
    return baseRenderer(records, back?.render(start, end)).html
  }
  function renderImageRow(i) {
    const row = list[i], index = renderedIndexes[i]
    let renderer = baseRenderer
    if (variants.has(ds.recordIds[index])) {
      const own = prepareRecordDesigns(tpl, ds, [index], [row], photos, variants, baseDesign, { outputDpi, encodeDerivatives })
      renderer = renderEngine.prepareHtmlRenderer(tpl, { withToolbar: false, preparedDesign: own })
    }
    return renderer([row])
  }
  const assets = () => [...new Set([tpl.background, ...photos.assets,
    ...[doc, ...[...variants.values()].map(item => item.design)].flatMap(d => Object.keys(d?.assets || {})),
    ...(back?.usedAssets || [])])]
  if (mirror) return {
    archive: renderEngine.prepareHtmlRenderer(tpl, { withToolbar: true, preparedDesign: archiveDesign, printOffset, side, mirror })(list),
    render: (start, end) => baseRenderer(list.slice(start, end)),
    photoAssets: photos.assets, usedAssets: assets(), templateName: tpl.name }
  return {
    ...(groups && { groups }),
    ...(forImages ? { renderImageRow } : forBatches ? { renderBatch }
      : { html: renderEngine.buildHtml(tpl, list, { withToolbar: false, preparedDesign, printOffset, mirror: previewMirror }) }),
    // 归档快照用 archiveDesign（原件），与出片用的 preparedDesign 分开——见函数头注释
    ...(!previewOnly && {
      snapshotHtml: renderEngine.buildHtml(tpl, list, { withToolbar: true, preparedDesign: archiveDesign, printOffset,
        side, reverse: back?.archive, groups }),
    }),
    recordCount: shownPage === null ? list.length : fullCount,
    photoAssets: back ? [...new Set([...photos.assets, ...back.photoAssets])] : photos.assets,
    ...((forBatches || forImages) && { usedAssets: assets() }),
    pageCount: back ? pageCount * 2 : groups ? groups.reduce((n,g) => n + Math.ceil(g.rows.length / perPage), 0) : shownPage === null ? pageCount : fullPages,
    renderedPageCount: pageCount,
    previewPage: shownPage,
    overprint: savedTemplate.overprint === true,
    showPaper: reference,
    bgDpi,
    designInfo: preparedDesign.info,
    // 出片分辨率与本次实际优化结果：界面据此如实显示「多少张降到了目标 DPI、省了多少」
    outputDpi: output?.dpi ?? null,
    // 体积是**模型**不是预言（见 output-dpi 顶部）：界面必须带「约」字，
    // 导出完成后一律用真实字节数覆盖它。
    // 烘焙件（I-50）只嵌一份，所以按 1 份计入——它恰好把「带效果的固定图片逐页各栅格化一份」
    // 那部分体积从预估里去掉（那部分以前根本没被算进来，等于对 9.8 GB 一声不吭）。
    ...(deferred ? { outputEstimateDeferred:true } : outputEstimates(output, outputEstimateIncomplete, preparedDesign.bake?.pixels)),
    // 固定图片烘焙统计（I-50）：界面据此说明「几个带效果的底图已烘焙成单张图」
    bake: preparedDesign.bake,
    layout: layout.enabled
      ? (layout.fold
        ? { enabled: true, fold: true, perPage: 1 }
        : { enabled: true, cols: layout.cols, rows: layout.rows, perPage: layout.perPage })
      // 回退时必须带上 mode 与 reason：少了它们，前端无法区分「多联放不下已按单页出片」
      // 与「本来就是单页版式」，用户只会看到结果和预期不符却不知发生了什么
      : { enabled: false, mode: tpl.layout?.mode || 'single', reason: layout.reason || '' },
    templateName: tpl.name,
    datasetName: ds.name,
    page: { id: spec.id, name: spec.name, w: spec.w, h: spec.h },
    scope: scopeInfo(scope.selection, ds.rows.length),
    selection: scope.selection,
    historyRows: (forImages || forBatches) ? renderedIndexes.map(i => [ds.recordIds[i], rowDigest(ds.rows[i])]) : undefined,
    selectionIds: scope.selection === null ? null : scope.selection.map(index => ds.recordIds[index]),
  }
}

function outputEstimates(output, outputEstimateIncomplete, bakedPixels = 0) {
  return {
    outputEstimateBytes: outputEstimateIncomplete ? null : estimatePdfBytes((output?.embeddedPixels || 0) + bakedPixels),
    outputOriginalEstimateBytes: outputEstimateIncomplete ? null : estimatePdfBytes(output?.originalEmbeddedPixels),
    outputEstimateIncomplete,
    output,
  }
}

/**
 * PDF/归档文件名清洗。
 *
 * 模板名是用户自由输入，会被直接拼进保存对话框的 defaultPath，
 * 除了路径非法字符，Windows 还有两类硬限制：
 * - 保留设备名（CON / PRN / AUX / NUL / COM1…）——用这些名字保存会静默失败或写到别处
 * - 结尾的点与空格——被系统悄悄截掉，用户以为存成了 A.pdf 其实是 A
 * 所以这两类也要处理，不然「导出成功」和「文件在哪」对不上。
 */
const WIN_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?= *\.|$)/i

function sanitizeFilename(name) {
  const s = String(name ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')   // 路径非法字符与控制字符
    .replace(/[. ]+$/, '')// 结尾的点/空格会被系统截断
    .trim()
  const safe = WIN_RESERVED.test(s) ? `_${s}` : s
  return safe.slice(0, 80).replace(/[\ud800-\udbff]$/, '').replace(/[. ]+$/, '') || '未命名'
}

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
    ...(snapshotRel && historyRows ? { scopeDigest: rowDigest(historyRows) } : {}),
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
    try {
      fs.copyFileSync(path.join(DATA_DIR, `${JOBS_STORE}.json`), path.join(DATA_DIR, `${JOBS_STORE}.json.bak`))
      retentionCleanup.backupUpdated = true
    } catch { retentionCleanup.backupUpdated = false }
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

// Keep per-row hashes out of the history index. Never infer identities from positions.
function readHistoryRows(job) {
  if (!job?.scopeDigest || !job.snapshot) throw new Error('缺少人员范围存档，请手动选择打印行')
  const file = path.join(archiveDirectoryForJob(job), 'scope.json')
  if (!fs.lstatSync(file).isFile()) throw new Error('历史范围文件异常')
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (!Array.isArray(saved) || saved.length !== job.recordCount || rowDigest(saved) !== job.scopeDigest ||
      saved.some(row => !Array.isArray(row) || row.length !== 2 || typeof row[0] !== 'string' ||
        !row[0] || typeof row[1] !== 'string' || !/^[a-f0-9]{64}$/.test(row[1])) ||
      new Map(saved).size !== saved.length) throw new Error('历史人员范围校验失败')
  return saved
}

function historyScope(id, changesOnly) {
  const job = listJobs().find(item => item.id === id)
  const saved = readHistoryRows(job)
  if (!changesOnly) return saved.map(([key]) => key)
  const ds = dataset.getDataset(job.datasetId)
  const previous = new Map(saved)
  return ds.recordIds.filter((key, i) => previous.has(key) ? previous.get(key) !== rowDigest(ds.rows[i]) : !job.partial)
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
    for (const [id, digest] of saved) {
      if (current.has(id) && !previous.has(id)) previous.set(id, digest)
    }
    checked++
    if (previous.size === current.size) break
  }
  const missing = [], changed = [], uncertain = []
  ds.recordIds.forEach((id, i) => {
    if (!previous.has(id)) missing.push(id)
    else if (!previous.get(id)) uncertain.push(id)
    else if (previous.get(id) !== rowDigest(ds.rows[i])) changed.push(id)
  })
  return { missing, changed, uncertain, checked, skipped }
}

function listJobs() {
  return loadJson(JOBS_STORE, { expect: 'array' }) || []
}

/**
 * 留痕记录里的快照相对路径 → 绝对路径（不存在即抛错）。
 * 路径必须过守卫：snapshot 来自可被手工编辑的 JSON，`../` 会读到数据目录外的文件，
 * 且该路径会直接交给 BrowserWindow 渲染。
 */
function resolveSnapshot(jobId) {
  const job = listJobs().find((j) => j.id === String(jobId))
  if (!job) throw new Error(`打印记录已不存在（可能已被删除）`)
  if (!job.snapshot) throw new Error('该记录没有归档快照（取消的打印不落盘）')
  const abs = path.join(archiveDirectoryForJob(job), 'snapshot.html')
  const stat = fs.lstatSync(abs, { throwIfNoEntry: false })
  if (!stat) throw new Error('归档快照文件已丢失（可能被手动清理），无法查看')
  if (!stat.isFile()) throw new Error('归档快照文件异常，无法查看')
  return abs
}

/**
 * 删除打印任务：元数据移除 + 归档目录清理。
 * 归档目录（archive/<月>/<jobId>/）含 snapshot.html，变量图快照另含 photos/ 原件，
 * 只允许清理该任务自己拥有的目录；清理失败保留记录，允许用户重试。
 * 不删除外部 PDF、共享素材或名单的累计打印状态。
 */
function deleteJob(jobId) {
  const jobs = listJobs()
  // 遍历全部匹配项而非 find 首条：id 意外重复时（外部改过 JSON），
  // 只清首条目录会让另一条变成无元数据的孤儿快照，永久占盘
  const matched = jobs.filter((j) => j.id === String(jobId))
  if (!matched.length) throw new Error(`打印记录已不存在（可能已被删除）`)
  // 所有路径先验证，再开始删除；被篡改的 snapshot 不得指向其他任务/素材目录。
  const dirs = new Set()
  for (const job of matched) {
    // 取消态没有归档快照（snapshot 为 null），仅删元数据即可
    if (!job.snapshot) continue
    dirs.add(archiveDirectoryForJob(job))
  }
  for (const jobDir of dirs) {
    try {
      fs.rmSync(jobDir, { recursive: true, force: true })
      if (fs.existsSync(jobDir)) throw new Error('目录仍存在')
    } catch (err) {
      // 这句会显示在打印历史的操作反馈上，所以 err.message（可能含路径/errno）不能直接拼（I-48）
      throw new Error(`归档清理失败，打印记录已保留，可重试：${toUserMessage(err, '文件可能被其他程序占用')}`)
    }
    // 空月份目录没有归档内容，只在确实为空时移除。
    try { fs.rmdirSync(path.dirname(jobDir)) } catch { /* 其他任务或文件仍在，保留 */ }
  }
  saveJson(JOBS_STORE, jobs.filter((j) => j.id !== String(jobId)))
  // saveJson 默认保留上一版；删除后让恢复副本同步，防止损坏恢复时复活已删记录。
  let backupUpdated = true
  try {
    fs.copyFileSync(path.join(DATA_DIR, `${JOBS_STORE}.json`), path.join(DATA_DIR, `${JOBS_STORE}.json.bak`))
  } catch { backupUpdated = false }
  return { ok: true, archiveRemoved: true, backupUpdated }
}

module.exports = {
  validateBatch,
  photoPreflight,
  assertPhotoPreflight,
  buildBatchHtml,
  warmBatchBakes,
  createJob,
  listJobs,
  deleteJob,
  historyScope, reprintCandidates, readHistoryRows, archiveDirectoryForJob, resolveSnapshot,
  sanitizeFilename,
  normalizeSelection,
  resolveScope,
  scopeInfo,
  shouldMarkPrinted,
  planBatches,
  ARCHIVE_ROOT,
}
