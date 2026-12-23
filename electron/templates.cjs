/**
 * 模板领域层：模板 CRUD（全量快照写）、底图上传（真实尺寸 + 纸张建议）、
 * 变形预警计算、字体引用校验。
 *
 * 位置坐标系：字段 x/y 存页面百分比，纸张变化时排版自适应；
 * 字号存 pt（用户习惯单位），渲染时换算物理尺寸。
 */
const path = require('path')
const fs = require('fs')
const crypto = require('crypto')
const { loadJson, saveJson, resolveInsideDataDir } = require('./store.cjs')
const { imageSize, imageSizeFromBuffer, sniffImageExt } = require('./images.cjs')
const dataset = require('./dataset.cjs')
const designs = require('./designs.cjs')

const STORE_NAME = 'templates'
const BG_DIR = path.join(process.env.PRINTPRESS_DATA_DIR, 'print-bg')
const BG_EXTS = new Set(['.png', '.jpg', '.jpeg'])

const PAGE_SIZES = [
  { id: 'a3-landscape', name: 'A3 横版', w: 420, h: 297 },
  { id: 'a3-portrait', name: 'A3 竖版', w: 297, h: 420 },
  { id: 'a4-landscape', name: 'A4 横版', w: 297, h: 210 },
  { id: 'a4-portrait', name: 'A4 竖版', w: 210, h: 297 },
  // B5 用国内市售复印纸规格（JIS 182×257），面积介于 A4 与 A5 之间
  { id: 'b5-landscape', name: 'B5 横版', w: 257, h: 182 },
  { id: 'b5-portrait', name: 'B5 竖版', w: 182, h: 257 },
  { id: 'a5-landscape', name: 'A5 横版', w: 210, h: 148 },
  { id: 'a5-portrait', name: 'A5 竖版', w: 148, h: 210 },
  { id: 'a6-landscape', name: 'A6 横版', w: 148, h: 105 },
  { id: 'a6-portrait', name: 'A6 竖版', w: 105, h: 148 },
]

/**
 * 常见小尺寸成品预设（mm）——多联拼版的「成品尺寸」选项。
 * 覆盖证件照 / 相纸 / 常用卡片；用户也可填自定义尺寸（预设只是省事，不是限制）。
 * 尺寸为国内通行规格：1 寸 25×35、2 寸 35×49、5 寸（5R）89×127 等。
 */
const ITEM_SIZES = [
  { id: 'photo-1s', name: '小 1 寸 22×32', w: 22, h: 32 },
  { id: 'photo-1', name: '1 寸 25×35', w: 25, h: 35 },
  { id: 'photo-2s', name: '小 2 寸 35×45', w: 35, h: 45 },
  { id: 'photo-2', name: '2 寸 35×49', w: 35, h: 49 },
  { id: 'photo-3', name: '3 寸 54×89', w: 54, h: 89 },
  { id: 'photo-5', name: '5 寸 89×127', w: 89, h: 127 },
  { id: 'photo-6', name: '6 寸 102×152', w: 102, h: 152 },
  { id: 'card-badge', name: '胸卡 85×54', w: 85, h: 54 },
  { id: 'card-tent', name: '桌牌 200×100', w: 200, h: 100 },
]

function loadAll() {
  return loadJson(STORE_NAME, { expect: 'array' }) || []
}

function persistAll(list) {
  saveJson(STORE_NAME, list)
}

// 只供启动迁移调用。整组校验完成后一次换入，避免中断时出现新旧混排。
function replaceBuiltinTemplates(defs, datasetId, isLegacy) {
  const ds = dataset.getDataset(datasetId)
  const now = new Date().toISOString()
  const ids = new Set(defs.map(t => t.id))
  const keep = loadAll().filter(t => !ids.has(t.id) && !isLegacy(t))
  const builtins = defs.map(def => {
    const bad = validateLayout(def)
    if (bad.length) throw new Error(bad.join('；'))
    assertPrintableFields(def, ds)
    return { ...def, origin: 'builtin', datasetId, createdAt: now, updatedAt: now }
  })
  persistAll([...builtins, ...keep])
  return keep.map(t => t.background).filter(Boolean)
}

/** Mark the requested template ids as built-in, including rows misclassified by an earlier release. */
function markLegacyBuiltinTemplates(ids) {
  const targets = new Set((Array.isArray(ids) ? ids : []).map(String))
  if (!targets.size) return 0
  const list = loadAll()
  let changed = 0
  for (const template of list) {
    if (!targets.has(template.id) || template.origin === 'builtin') continue
    template.origin = 'builtin'
    changed += 1
  }
  if (changed) persistAll(list)
  return changed
}

function listTemplates() {
  const sources = dataset.templateSources()
  const engine = require('./render-engine.cjs')
  const { paperLayout } = require('./output-plan.cjs')
  return loadAll().map((t) => {
    const ds = sources.get(t.datasetId)
    const spec = engine.pageSpec(t.pageSize)
    let photoCount = 0
    let fixed = Boolean(t.background)
    let designMissing = false
    if (t.backgroundDesign) {
      try {
        const visible = designs.getDesign(t.backgroundDesign.id, t.backgroundDesign.revision).layers
          .filter(l => l.visible && !l.editorOnly && l.opacity > 0)
        photoCount = visible.filter(l => l.variable).length
        fixed = visible.some(l => !l.variable)
      }
      catch { designMissing = true }
    }
    const keys = [...new Set((t.fields || []).map(f => f.column || f.key).filter(Boolean))]
    const missing = ds ? matchFields(t, ds).missing : []
    const invalidRule = ds && t.fields?.some(f => f.when && !ds.columns.some(c => c.key === f.when.column))
    const issue = !ds ? '未关联有效名单'
      : designMissing ? '底图工程不可用'
      : missing.length ? '字段缺失或未启用打印 · ' + [...new Set(missing.map(f => f.label))].join('、')
      : invalidRule ? '显示条件引用的列已删除' : ''
    const labels = keys.map(key => ds?.columns.find(c => c.key === key)?.alias || key)
    if (photoCount) labels.push('变量照片')
    return {
      id: t.id,
      name: t.name,
      origin: t.origin === 'builtin' ? 'builtin' : 'user',
      ...(t.origin === 'builtin' && t.format ? { format: t.format, preview: t.background } : {}),
      pageSize: t.pageSize,
      paper: paperLayout(spec, engine.resolveLayout(t.layout, spec)),
      fixedOnly: !t.overprint && fixed && !photoCount && !t.fields?.length,
      fieldCount: (t.fields || []).length,
      bundleFields: labels,
      bundleIssue: issue,
      photoCount,
      hasBackground: Boolean(t.background || t.backgroundDesign),
      overprint: t.overprint === true,
      datasetId: t.datasetId || '',
      datasetName: ds ? ds.name : '',
      updatedAt: t.updatedAt,
    }
  })
  // 最近编辑的置顶：刚保存的模板在下拉/列表里第一眼就能看到
  .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
}

function getTemplate(id) {
  const t = loadAll().find((x) => x.id === id)
  if (!t) throw new Error(`所选模板已不存在（可能已被删除），请刷新后重试`)
  return t
}

/** 全量快照保存：有 id 更新，无 id 新建。模板必须绑定数据集（打印中心按模板直接带出） */
/**
 * 字段布局自检：坐标与对齐是否会让文字跑出纸面。
 *
 * 为什么不留到打印时才发现：一个align=center 且 x=0 的字段，
 * 文字有一半在纸外；出口校验会把它判成「每条都超宽」，
 * 500 条名单刷出 500 条警报，用户只会以为校验坏了。
 * 布局是设计问题，就该在保存（画布上）时拦下并说清楚，而不是打印时刷假信号。
 */
function validateLayout(template) {
  const bad = []
  for (const f of template.fields || []) {
    if (!(f.column || f.key)) continue
    const label = f.label || f.column || f.key
    const x = Number(f.x)
    const y = Number(f.y)
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      bad.push(`「${label}」坐标不是有效数值`)
      continue
    }
    if (x < 0 || x > 100 || y < 0 || y > 100) {
      bad.push(`「${label}」坐标越界（x=${x}%、y=${y}%，须在 0–100%内）`)
      continue
    }
    // 贴边会让文字越出纸面：居中字段的中心线不能在 0% 或 100%
    if (f.align === 'center' && (x === 0 || x === 100)) {
      bad.push(`「${label}」居中对齐却贴在纸张边缘（x=${x}%），文字会有一半印到纸外`)
    }
  }
  return bad
}

/**
 * 删除一张底图文件（带路径守卫）。
 *
 * 底图上传即落盘、文件名带时间戳前缀，一个文件只归一条模板用；
 * 不清理的话 print-bg 会随「换底图 / 移除底图 / 删模板」持续膨胀。
 *
 * 路径必须过守卫：background 来自可被手工编辑的 JSON，`../` 会删到数据目录外。
 */
function removeBgFile(bgPath) {
  if (!bgPath) return false
  // 单图底图清理不能删除图层工程共用素材（或数据目录中的其他文件）。
  const relative = String(bgPath).replace(/\\/g, '/')
  if (!/^print-bg\/[^/]+\.(png|jpe?g)$/i.test(relative)) return false
  try {
    fs.unlinkSync(resolveInsideDataDir(relative))
    return true
  } catch (err) {
    // 越界 / 文件已不在：留痕但不让调用方失败
    console.warn(`[templates] 底图清理跳过（${err.message}）`)
    return false
  }
}

// 普通保存和项目批量复制共用校验。此处只整理待保存的对象，不发布模板或素材引用。
function prepareTemplate(template, { checkPhotoBinding = false } = {}) {
  if (!template || typeof template !== 'object') throw new Error('模板数据为空')
  if (template.overprint !== undefined && typeof template.overprint !== 'boolean') throw new Error('套打设置无效')
  if (!template.name || !String(template.name).trim()) throw new Error('模板名称不能为空')
  // 参考线只用于编辑视图；仍需校验持久化数据，避免损坏的坐标进入模板快照。
  if (template.editorGuides !== undefined) {
    if (!Array.isArray(template.editorGuides) || template.editorGuides.length > 100) throw new Error('模板参考线最多支持 100 条')
    const ids = new Set()
    for (const guide of template.editorGuides) {
      if (!guide || typeof guide.id !== 'string' || !guide.id || ids.has(guide.id)
        || !['x', 'y'].includes(guide.axis) || !Number.isFinite(guide.position)
        || guide.position < -10000 || guide.position > 10000) throw new Error('模板参考线数据无效')
      ids.add(guide.id)
    }
  }
  // 延迟加载避免 render-engine 引用本文件纸张常量时产生循环初始化。
  const design = template.backgroundDesign && require('./render-engine.cjs').resolveTemplateDesign(template)
  if (!template.datasetId) throw new Error('模板必须关联数据集（先在工具栏选择数据集）')
  const layoutBad = validateLayout(template)
  if (layoutBad.length) {
    throw new Error(
      `字段布局有 ${layoutBad.length} 处问题，保存后印出来会出纸：${layoutBad.join('；')}。` +
      '请在画布上把这些字段拖回纸面内')
  }
  const ds = dataset.getDataset(String(template.datasetId)) // 不存在则抛错
  if (checkPhotoBinding && design?.layers.some(l => l.variable && l.visible && !l.editorOnly && l.opacity > 0) &&
      !ds.columns.some(c => c.key === ds.photoMatchColumn)) {
    throw Error(`请先在「${ds.name}」中选择配图列，再复制含变量照片的模板`)
  }
  const processing = require('./photo-processing.cjs').current(ds.id)
  if (processing?.enabled && processing.column === ds.photoMatchColumn) {
    template.photoProcessingRecipe = require('./photo-processing-pixels.cjs').normalizeRecipe(processing.recipe)
    template.photoProcessingModel = require('./photo-models.cjs').photoModel(processing.model).id
  } else if (template.photoProcessingRecipe) {
    template.photoProcessingRecipe = require('./photo-processing-pixels.cjs').normalizeRecipe(template.photoProcessingRecipe)
    if (template.photoProcessingModel != null) template.photoProcessingModel = require('./photo-models.cjs').photoModel(template.photoProcessingModel).id
  }
  // 出口把关：画布上每个字段都必须对上数据集已激活打印的列——
  // 总数对不上（换数据集残留的失效字段 / 数据页事后取消「印」）不允许保存通过
  assertPrintableFields(template, ds)
  return [template.background, ...Object.keys(design?.assets || {})]
}

function initUserTemplate(template, now) {
  // 另存副本不能继承内置身份或固定的成品规格说明。
  template.origin = 'user'
  delete template.format
  template.id = `tpl_${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`
  template.createdAt = now
  template.updatedAt = now
}

function saveTemplate(template) {
  const references = prepareTemplate(template)
  const list = loadAll()
  const now = new Date().toISOString()
  if (template.id) {
    const idx = list.findIndex((x) => x.id === template.id)
    if (idx === -1) throw new Error(`所选模板已不存在（可能已被删除），请刷新后重试`)
    if (list[idx].origin === 'builtin') {
      throw new Error('系统内置模板不能覆盖，请另存为常用模板')
    }
    template.origin = 'user'
    template.updatedAt = now
    list[idx] = template
  } else {
    initUserTemplate(template, now)
    list.push(template)
  }
  persistAll(list)
  require('./asset-reminder.cjs').record(references)
  // 这里**不**顺手清底图：底图文件与模板记录是两回事，
  // 文件的生死由「用户还要不要它」决定（换掉 / 移除的那一刻就删，见 discardBackground），
  // 不该等保存、也不该由保存来兜底。
  return template
}

// 校验后就地分配新 ID，项目按同一批对象生成任务。在同一写锁内同步写两份索引。
function saveTemplateCopies(copies, publish) {
  if (!copies.length) return publish()
  const before = loadAll()
  const now = new Date().toISOString()
  const references = copies.flatMap(template => {
    try {
      const assets = prepareTemplate(template, { checkPhotoBinding:true })
      initUserTemplate(template, now)
      return assets
    } catch (error) {
      throw Error(`无法复制「${template.name}」。${error.message}`, { cause:error })
    }
  })
  persistAll([...before, ...copies])
  let result
  try {
    result = publish()
  } catch (error) {
    try { saveJson(STORE_NAME, before, { preserveBackup:true }) }
    catch { throw Error('项目未保存，新增模板未能撤回。请检查常用模板后再重试。', { cause:error }) }
    throw error
  }
  require('./asset-reminder.cjs').record(references)
  return result
}

// A draft removal does not revoke the last committed template's reference.
function discardBackground(bgPathOrId, options = {}) {
  const ref = String(bgPathOrId || '')
  if (/^asset_[a-f0-9]{64}$/.test(ref)) {
    return require('./asset-library.cjs').discardIfEphemeral(ref, options)
  }
  // legacy：旧数据里 template.background 仍是 print-bg/ 路径；保留其他模板仍在用的原图。
  const stillReferenced = loadAll().some((template) =>
    template.background === ref)
  if (stillReferenced) return { removed: false }
  return { removed: removeBgFile(ref) }
}

function deleteTemplate(id) {
  const t = getTemplate(id)
  if (t.origin === 'builtin') {
    throw new Error('系统内置模板不可删除；如需定制，请先另存为常用模板')
  }
  const rest = loadAll().filter((x) => x.id !== id)
  persistAll(rest)
  try { require('./record-designs.cjs').forget({templateId:id}) } catch (error) { console.warn('[record-designs] cleanup deferred:', error.message) }
  // 连带清理底图：assetId 走分流（仍被引用则保留），旧 print-bg 路径按原逻辑（其他模板引用则保留）
  if (t.background) {
    if (/^asset_[a-f0-9]{64}$/.test(String(t.background))) {
      require('./asset-library.cjs').discardIfEphemeral(t.background)
    } else if (!rest.some((x) => x.background === t.background)) {
      removeBgFile(t.background)
    }
  }
  return { ok: true }
}

/** 所有模板引用的背景原件标识（assetId）；供素材库引用扫描，避免清理误删在用模板底图。 */
function listBackgroundAssetIds(options = {}) {
  const ids = []
  for (const t of loadAll()) {
    if (options.exceptTemplateId && t?.id === options.exceptTemplateId) continue
    if (t && typeof t.background === 'string' && /^asset_[a-f0-9]{64}$/.test(t.background)) ids.push(t.background)
  }
  return ids
}

/** Asset references captured by templates, including a pinned historical design revision. */
function listReferencedAssetIds(options = {}) {
  const ids = new Set(listBackgroundAssetIds(options))
  for (const template of loadAll()) {
    if (options.exceptTemplateId && template?.id === options.exceptTemplateId) continue
    const ref = template?.backgroundDesign
    if (ref === undefined || ref === null) continue
    if (typeof ref.id !== 'string' || !Number.isSafeInteger(ref.revision) || ref.revision < 1) {
      throw new Error('模板固定底图版本引用无效，已停止素材清理')
    }
    const design = designs.getDesign(ref.id, ref.revision)
    for (const assetId of Object.keys(design.assets || {})) ids.add(assetId)
  }
  return [...ids]
}

/**
 * 存量迁移：把旧 `print-bg/` 路径背景转为素材库 assetId（幂等，已是 assetId 跳过）。
 * 迁移后 `print-bg/` 目录留空，不主动删用户数据。损坏/已删文件跳过，前端 onBgError 兜底。
 */
function migrateBackgrounds() {
  if (!fs.existsSync(BG_DIR)) return { migrated: 0 }
  let migrated = 0
  const list = loadAll()
  let changed = false
  for (const t of list) {
    if (!t || typeof t.background !== 'string') continue
    if (!/^print-bg\/[^/\\]+\.(png|jpe?g)$/i.test(t.background)) continue
    try {
      const asset = designs.importImageFile(path.join(BG_DIR, path.basename(t.background)), 'ephemeral')
      t.background = asset.id
      migrated++
      changed = true
    } catch { /* 文件损坏/已删：留空，前端 onBgError 兜底 */ }
  }
  if (changed) persistAll(list)
  return { migrated }
}

/**
 * 底图比例与纸张比例差（相对纸张比例）。
 * >0.02 即预警（源项目同阈值）。
 */
function ratioDiff(pageW, pageH, imgW, imgH) {
  if (!imgW || !imgH || !pageW || !pageH) return 0
  return Math.abs(imgW / imgH - pageW / pageH) / (pageW / pageH)
}

/** 真实像素 → 毫米（按 96dpi） */
function pxToMm(px) {
  return Math.round((px / 96) * 25.4)
}

/** 纸张建议：比例最接近的标准纸张（差 ≤2% 命中），否则按像素换算自定义 */
function suggestPageSize(imgW, imgH) {
  const imgRatio = imgW / imgH
  let best = null
  let bestDiff = Infinity
  for (const p of PAGE_SIZES) {
    const diff = Math.abs(p.w / p.h - imgRatio) / (p.w / p.h)
    // A3 与 A4 等比（√2），平局时偏好更小的纸——A4 底图不应被建议成 A3
    const smaller = best && p.w * p.h < best.w * best.h
    if (diff < bestDiff || (diff === bestDiff && smaller)) { bestDiff = diff; best = p }
  }
  if (bestDiff <= 0.02) {
    return { matched: true, page: best, diff: bestDiff }
  }
  return {
    matched: false,
    page: { id: 'custom', name: '自定义', w: pxToMm(imgW), h: pxToMm(imgH) },
    diff: bestDiff,
  }
}

/**
 * 文件名消毒：只取主名，去掉路径分隔符与非法字符。
 * 拖拽传来的名字是任意字符串（可能含 `../` 或 Windows 保留字符），
 * 直接拼进目标路径会有越界 / 写坏文件的风险。
 */
// 用字符集合而非带 g 标志的正则：g 标志的 lastIndex 在多次 test() 之间会残留，
// 逐字符判断时极易漏判（每隔一个字符才命中一次）。
const ILLEGAL_CHARS = '\\/:*?"<>|'
function safeBaseName(rawName, fallback) {
  const main = path.basename(String(rawName || '')).replace(/\.[^.]*$/, '')
  let out = ''
  for (const ch of main) {
    if (ch.charCodeAt(0) < 32) continue // 控制字符直接丢弃（含 NUL）
    out += ILLEGAL_CHARS.indexOf(ch) >= 0 ? '_' : ch
  }
  const cleaned = out.replace(/^\.+/, '').trim()
  return cleaned.slice(0, 60) || fallback
}

/** 底图落盘公共逻辑：写进数据目录 + 读真实尺寸 + 纸张建议 */
function storeBackground(buf, baseName, ext) {
  const size = imageSizeFromBuffer(buf)
  if (!size) throw new Error('无法识别图片尺寸（支持 PNG / JPEG）')

  fs.mkdirSync(BG_DIR, { recursive: true })
  // 文件名前缀必须**唯一**，不能只靠 Date.now()：同一毫秒内连续两次上传会撞名，
  // 后一张静默覆盖前一张（CI 在快机器上抓到了：本机慢、隔了 >1ms 才一直没暴露）。
  // 与模板 id 同款做法：时间戳 + 随机段。
  const fileName = `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}-${baseName}${ext}`
  fs.writeFileSync(path.join(BG_DIR, fileName), buf)

  return {
    background: `print-bg/${fileName}`,
    width: size.width,
    height: size.height,
    suggest: suggestPageSize(size.width, size.height),
  }
}

/** 底图上传（对话框选文件 / CLI 指定路径）：改路由进素材库原件池，存 assetId 引用 */
function uploadBackground(srcPath) {
  const base = path.basename(srcPath)
  const ext = path.extname(base).toLowerCase()
  if (!BG_EXTS.has(ext)) throw new Error('仅支持 PNG / JPEG 图片')
  const asset = designs.importImageFile(srcPath, 'ephemeral')
  return {
    background: asset.id,
    width: asset.width,
    height: asset.height,
    suggest: suggestPageSize(asset.width, asset.height),
  }
}

/**
 * 底图上传（拖拽 / 剪贴板粘贴）：从内存字节写入，不需要源文件路径——
 * 截图粘贴进来的图片本来就只存在于剪贴板里，根本没有路径。
 *
 * 扩展名一律由内容嗅探决定，不采用前端给的文件名后缀。原件进素材库池（source 'ephemeral'）。
 */
function uploadBackgroundBytes(buf, rawName) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) throw new Error('图片内容为空')
  const ext = sniffImageExt(buf)
  if (!ext) throw new Error('仅支持 PNG / JPEG 图片')
  const asset = designs.importImageBytes({ name: rawName, base64: buf.toString('base64'), source: 'ephemeral' })
  return {
    background: asset.id,
    width: asset.width,
    height: asset.height,
    suggest: suggestPageSize(asset.width, asset.height),
  }
}

/** 字体引用校验：返回引用该 family 的模板名清单 */
function fontUsedBy(family) {
  return loadAll()
    .filter((t) => (t.fields || []).some((f) => f.fontFamily === family))
    .map((t) => t.name)
}

/**
 * 字段匹配核心（不依赖已存模板 id，新建/保存/换绑共用同一份判定）：
 * 模板上已放置的每个字段，都必须在目标数据集「已激活打印」（列头「印」）
 * 的列中存在。缺失即视为结构错配，杜绝渲染白版。
 */
function matchFields(tpl, ds) {
  const activated = new Set(
    (ds.columns || []).filter((c) => c.printOn === true).map((c) => c.key))
  const fields = (tpl.fields || [])
    .filter((f) => f.column || f.key)
    .map((f) => ({ key: f.column || f.key, label: f.label || f.column || f.key }))
  const missing = fields.filter((f) => !activated.has(f.key))
  return {
    ok: missing.length === 0,
    templateId: tpl.id || '',
    templateName: tpl.name || '',
    datasetId: ds.id,
    datasetName: ds.name,
    fieldCount: fields.length,
    activatedCount: activated.size,
    missing,
  }
}

function assertPrintableFields(template, ds) {
  const { validateCondition, qrBox } = require('./variable-fields.cjs')
  for (const field of template.fields || []) {
    validateCondition(field.when, ds.columns)
    if (field.kind === 'qr') {
      const engine = require('./render-engine.cjs')
      const spec = engine.pageSpec(template.pageSize)
      const layout = engine.resolveLayout(template.layout, spec)
      if (qrBox(field, layout.enabled ? layout.itemW : spec.w, layout.enabled ? layout.itemH : spec.h).overflow)
        throw Error(`「${field.label || field.column}」二维码超出成品边界，请缩小或移动到纸张内`)
    }
  }
  const m = matchFields(template, ds)
  if (!m.ok) {
    throw new Error(
      `模板 ${m.fieldCount} 个字段中有 ${m.missing.length} 个校验未通过：` +
      `${m.missing.map((x) => `「${x.label}」`).join('')}在数据集「${ds.name}」中不存在或未激活打印。` +
      '请删除画布上的失效字段，或去数据页表格列头点「印」激活后重试')
  }
}

/** 已存模板 × 数据集匹配校验（换绑预检、打印中心前置警告共用） */
function matchDataset(templateId, datasetId) {
  const tpl = getTemplate(String(templateId))
  const ds = dataset.getDataset(String(datasetId))
  const result = matchFields(tpl, ds)
  // 显示条件可引用未开启「印」的列。仅条件列缺失也不能直接换绑。
  const keys = new Set(ds.columns.map(c => c.key))
  for (const field of tpl.fields || []) {
    const key = field.when?.column
    if (key && !keys.has(key) && !result.missing.some(item => item.key === key)) {
      result.missing.push({ key, label:'显示条件 · ' + key })
      result.ok = false
    }
  }
  return result
}

/** 换绑数据集：必须先通过字段匹配校验，通过后更新绑定并持久化 */
function rebindDataset(templateId, datasetId) {
  const existing = getTemplate(String(templateId))
  if (existing.origin === 'builtin') {
    throw new Error('系统内置模板不可修改；如需更换数据集，请先另存为常用模板')
  }
  const m = matchDataset(templateId, datasetId)
  if (!m.ok) {
    const err = new Error(
      `字段不匹配：${m.missing.map((x) => x.label).join('、')} 未在新数据集激活打印（列头点「印」后再换绑）`)
    err.missing = m.missing
    throw err
  }
  const list = loadAll()
  const t = list.find((x) => x.id === String(templateId))
  t.datasetId = String(datasetId)
  persistAll(list)
  return { ok: true, datasetId: t.datasetId, datasetName: m.datasetName }
}

module.exports = {
  PAGE_SIZES,
  ITEM_SIZES,
  listTemplates,
  getTemplate,
  saveTemplate,
  saveTemplateCopies,
  deleteTemplate,
  uploadBackground,
  uploadBackgroundBytes,
  discardBackground,
  suggestPageSize,
  ratioDiff,
  fontUsedBy,
  matchFields,
  assertPrintableFields,
  matchDataset,
  rebindDataset,
  listBackgroundAssetIds,
  listReferencedAssetIds,
  migrateBackgrounds,
  markLegacyBuiltinTemplates,
  replaceBuiltinTemplates,
}
