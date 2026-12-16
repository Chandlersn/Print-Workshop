/**
 * 渲染引擎：模板 × 记录 → 可打印 HTML（一记录一页）。
 *
 * 从 workbench server/print/routes.py 的 build_html 移植，输出语义保持一致：
 * - 字段百分比坐标 + translateX 对齐修正（不指定宽度也能居中/右对齐准确）
 * - 字号单位 pt，@page 毫米尺寸，page-break-after 分页
 * 与源项目的差异点：底图/上传字体走 pp:// 协议读本地数据目录（无 HTTP 服务器）。
 */
const fs = require('fs')
const fonts = require('./fonts.cjs')
const { resolveInsideDataDir } = require('./store.cjs')
const { PAGE_SIZES } = require('./templates.cjs')
const { fieldDirection, graphemes } = require('./field-text.cjs')

// 媒体根目录（主进程启动即设定；测试也会注入）。文件缺失时回退到 pp://。
const DATA_DIR = process.env.PRINTPRESS_DATA_DIR

/**
 * 媒体文件相对路径 → base64 data URI，内联进 HTML。
 *
 * 为什么要内联（而非继续用 pp://media/...）：
 * - 渲染产物（直打 HTML / PDF / 归档快照）会在三种上下文被消费：
 *   ① 打印/导出用的隐藏窗口，以 `data:text/html` 加载 → 从该 opaque origin
 *      请求 pp:// 资源会被浏览器拦截，底图直接丢；
 *   ② 归档快照经 `shell.openPath` 在**系统默认浏览器**打开，pp:// 在浏览器里
 *      是无意义协议，底图、字体全失；
 *   ③ 内联后产物完全自包含，上述上下文一律正常，且快照可长期独立留存。
 * 文件不存在（被手动删/测试夹具未建）时回退 pp://，保持历史口径、缺图不崩。
 */
function mimeFor(rel) {
  const ext = String(rel).split('.').pop().toLowerCase()
  const map = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
    webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml',
    ttf: 'font/ttf', otf: 'font/otf', ttc: 'font/collection',
    woff: 'font/woff', woff2: 'font/woff2',
  }
  return map[ext] || 'application/octet-stream'
}

function readMediaFile(rel) {
  if (!DATA_DIR || !rel) return null
  try {
    const relative = String(rel).replace(/\\/g, '/')
    const abs = /^(design-assets|ephemeral-assets|photo-assets)\//.test(relative)
      ? require('./asset-storage.cjs').resolveAssetPath(relative)
      : resolveInsideDataDir(relative)
    if (!fs.existsSync(abs)) return null
    return fs.readFileSync(abs)
  } catch {
    return null
  }
}

/** 媒体相对路径 → 内联 data URI；文件缺失回退 pp:// */
function inlineUrl(rel) {
  const buf = readMediaFile(rel)
  if (!buf) return mediaUrl(rel)
  return `data:${mimeFor(rel)};base64,${buf.toString('base64')}`
}

/**
 * 模板底图可能是两种形态（向后兼容）：
 * - `asset_<sha256>`（新）：原件在两个池子之一（`design-assets/` 素材库、
 *   `ephemeral-assets/` 临时底图，I-51），取回其相对路径供 inlineUrl 读；
 * - `print-bg/...`（旧，未迁移）：原样返回，inlineUrl 按数据目录相对路径读。
 */
function resolveBackgroundMedia(background) {
  if (!background) return null
  if (/^asset_[a-f0-9]{64}$/.test(background)) {
    try {
      const asset = require('./designs.cjs').assetInfo(background)
      return asset.path
    } catch {
      return null
    }
  }
  return background
}

// 扩展名 → @font-face format（与 workbench _FONT_FORMAT 一致，补 ttc）
const FONT_FORMATS = {
  ttf: 'truetype',
  otf: 'opentype',
  ttc: 'collection',
  woff: 'woff',
  woff2: 'woff2',
}

function escapeHtml(v) {
  const s = v === null || v === undefined ? '' : String(v)
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** 数据目录相对路径 → pp:// URL。文件名分段编码，中文文件名可用 */
function mediaUrl(rel) {
  return 'pp://media/' + String(rel).replace(/\\/g, '/').split('/')
    .map(encodeURIComponent).join('/')
}

/**
 * 数值钳制：坐标/字号都来自可被手工编辑的 JSON，越界会让版式计算失真
 * （实测 itemW=0.001 时 perPage 达 6.2e10）或让 Chromium 排版卡死。
 * 渲染层 UI 已有同样的范围限制（颜色/字号输入框），这里是主进程侧的兜底。
 */
function clampNum(v, lo, hi, dflt) {
  const n = Number(v)
  if (!Number.isFinite(n)) return dflt
  return Math.min(hi, Math.max(lo, n))
}

/** 颜色白名单：渲染层本就是 <input type="color">，只会产出 #rgb/#rrggbb */
function safeColor(v) {
  const s = String(v == null ? '' : v).trim()
  return /^#[0-9a-f]{3,8}$/i.test(s) ? s : ''
}

/**
 * 字段定位样式（与 workbench _field_style 语义一致）。
 * 居中/右对齐用 translate 修正，因此不需要指定宽度。
 *
 * 安全：这里拼的是 `style="..."` 属性值，而模板 JSON 是用户可触达的文件。
 * 属性值里出现一个 `"` 就能闭合属性、注入任意标签，且该 HTML 会被预览 iframe
 * 与打印窗口渲染——所以每个拼进去的值都必须先钳制/转义，不能裸拼。
 */
const { fitField, usesFit } = require('./field-fit.cjs')
const { matchesCondition, qrSvg } = require('./variable-fields.cjs')
function fieldStyle(f, fit) {
  const x = clampNum(f.x, 0, 100, 0)
  const y = clampNum(f.y, 0, 100, 0)
  // 与模板画布一致：没有保存对齐值时固定文字左端，避免长度变化带动起点漂移。
  const rawAlign = f.align || 'left'
  const align = ['left', 'center', 'right'].includes(rawAlign) ? rawAlign : 'left'
  const parts = [`left:${x}%;`, `top:${y}%;`]
  if (Number.isFinite(Number(f.boxWidth)) && Number(f.boxWidth) > 0) parts.push(`width:${clampNum(f.boxWidth, 0.1, 1000, 1)}%;`)
  if (Number.isFinite(Number(f.boxHeight)) && Number(f.boxHeight) > 0) parts.push(`height:${clampNum(f.boxHeight, 0.1, 1000, 1)}%;`)
  if (align === 'center') parts.push('transform:translateX(-50%);')
  else if (align === 'right') parts.push('transform:translateX(-100%);')
  const fontSize = fit?.size ?? clampNum(f.fontSize, 1, 500, 12)
  if (fit) parts.push('line-height:1.2;', 'letter-spacing:' + fit.spacing + 'pt;')
  if (fontSize) parts.push(`font-size:${fontSize}pt;`)
  if (f.bold) parts.push('font-weight:bold;')
  const color = safeColor(f.color)
  if (color) parts.push(`color:${color};`)
  if (f.fontFamily) {
    // 用与 @font-face 声明相同的规范化，保证字段引用的名字能被匹配上
    const fam = normalizeFamily(f.fontFamily)
    if (fam) parts.push(`font-family:'${fam}';`)
  }
  parts.push(`text-align:${align};`)
  // 此返回值写进 HTML 属性；字体名中的 &copy 等合法文件名片段不能被当成实体解码。
  return escapeHtml(parts.join(''))
}

/**
 * family 名规范化：上传文件名里可能带引号等 CSS 语法字符（`测试'楷体.ttf`），
 * 而模板里存的往往也是用户手输的原名。@font-face 声明与字段引用必须归一到
 * 同一个字符串，否则字体声明存在却匹配不上（表现为「字体没生效」）。
 * 剔除集：引号、反斜杠、分号、大括号、圆括号——它们在 CSS 字符串内有语法意义。
 */
const normalizeFamily = fonts.normalizeFamily

/**
 * 为已上传字体生成 @font-face（family 名 = 去扩展名文件名，画布与渲染共用）。
 * @param {string[]} [onlyFamilies] 只输出这些 family —— 传入模板实际用到的字体集合，
 *   避免把用户上传的每一个字体都 base64 内联进每份 HTML（实测 4 个 3MB 字体
 *   会让单份 HTML 膨胀到 16MB，且出片要构建 preview + snapshot 两份）。
 */
function fontFaceCss(onlyFamilies) {
  const want = Array.isArray(onlyFamilies)
    ? new Set(onlyFamilies.map(normalizeFamily).filter(Boolean))
    : null
  const rules = require('./builtin-fonts.cjs').fontRules(want)
  for (const f of fonts.uploadedFonts()) {
    const fam = normalizeFamily(f.family)
    if (!fam || require('./builtin-fonts.cjs').isBuiltin(fam)) continue
    if (want && !want.has(fam)) continue
    const ext = f.file.split('.').pop().toLowerCase()
    const fmt = FONT_FORMATS[ext]
    if (!fmt) continue
    rules.push(`@font-face { font-family:'${fam}'; src:url('${inlineUrl('print-fonts/' + f.file)}') format('${fmt}'); }`)
  }
  return rules.join('\n')
}

/** 固定版本的底图必须与实际成品同尺寸，禁止在拼版回退时悄悄拉伸。 */
function resolveTemplateDesign(template) {
  if (!template.backgroundDesign) return null
  if (template.background) throw new Error('模板不能同时使用图片底图和图层工程底图')
  const ref = template.backgroundDesign
  if (!ref.id || !Number.isInteger(ref.revision) || ref.revision < 1) {
    throw new Error('底图工程必须引用已保存的固定版本')
  }
  const doc = require('./designs.cjs').resolveDesign(ref)
  const spec = pageSpec(template.pageSize)
  const layout = resolveLayout(template.layout, spec)
  if (template.layout?.mode === 'grid' && !layout.enabled) {
    throw new Error('底图工程无法应用：当前纸张放不下有效多联版式，请调整纸张或成品尺寸')
  }
  const w = layout.enabled ? layout.itemW : spec.w
  const h = layout.enabled ? layout.itemH : spec.h
  if (Math.abs(doc.artboard.w - w) > 0.01 || Math.abs(doc.artboard.h - h) > 0.01) {
    throw new Error(`底图工程尺寸 ${doc.artboard.w}×${doc.artboard.h}mm 与成品 ${w}×${h}mm 不一致，请调整工程或成品尺寸`)
  }
  return doc
}

/**
 * 一次批量任务共用经过校验的静态工程资源，预览与归档不重复读取大图。
 *
 * `options.outputDpi` 是出片分辨率（契约 I-49）：照片按图框毫米尺寸降到目标 DPI 再交给
 * Chromium，PDF 体积随嵌入像素数等比下降。**传 `null` 表示原图**——归档快照必须走这条路，
 * 它留的是原件字节，不是出片表征。预览同样不受影响（预览读的是 `html`，但只渲染一页）。
 */
function prepareTemplateDesign(template, photos = null, options = {}) {
  const source = resolveTemplateDesign(template)
  if (!source) return { html: '', css: '', fontFamilies: [], info: null, output: null, bake: null }
  // 套打保留变量照片的原始坐标、样式和组透明度。隐藏固定成员，维持组引用完整。
  const design = template.overprint === true ? {
    ...source,
    artboard: { w: source.artboard.w, h: source.artboard.h, background: 'transparent' },
    layers: source.layers.map(layer => layer.variable ? layer : { ...layer, visible: false }),
  } : source
  const { renderDesign, imageDpi } = require('./design-layout.cjs')
  const outputDpi = require('./output-dpi.cjs')
  /**
   * 固定图片烘焙（契约 I-50）。**这里只读缓存、不渲染**：真正把带效果的固定图层烘成 PNG
   * 要拉离屏窗口截图（异步），而本函数是同步的（`buildBatchHtml` 被预览、CLI、二十来个
   * 测试同步调用）。所以出片动作前先 `await printDomain.warmBatchBakes(...)` 预跑，
   * 到这里只做命中替换；**没命中就不烘**，该图层照旧按原样渲染，绝不为了烘焙把链路改成异步。
   *
   * `bake: false` 显式关掉（归档快照用）：归档留原件，不留出片表征——与 I-49 同一条纪律。
   */
  const bake = options.bake === false || template.overprint === true
    ? { stats: null, overrides: new Map() }
    : outputDpi.readFixedBakes({ design, dpi: options.outputDpi })
  const assetUrls = new Map()
  const renderOptions = {
    classPrefix: options.classPrefix || 'print-design',
    fontFamily: normalizeFamily,
    assetUrl: (asset) => {
      if (assetUrls.has(asset.path)) return assetUrls.get(asset.path)
      const bytes = readMediaFile(asset.path)
      if (!bytes) throw new Error(`底图素材缺失或无法读取：${asset.name || asset.path}`)
      const url = `data:${mimeFor(asset.path)};base64,${bytes.toString('base64')}`
      assetUrls.set(asset.path, url)
      return url
    },
    // 命中烘焙件的图层改画那张 PNG；未命中的图层原样返回 null（渲染侧照旧走 CSS 效果）
    ...(bake.overrides.size ? { bakedLayer: (layer) => bake.overrides.get(layer.id) || null } : {}),
  }
  const rendered = renderDesign(design, renderOptions)
  /**
   * 出片分辨率（契约 I-49）。
   *
   * **规划与编码分开**：规划只靠 `photos.geometry`（prepareRows 顺手量到的），零额外 I/O，
   * 所以预览也能准确报出「这次大约多大」；编码才真的读原件、缩放、落盘。
   *
   * `encodeDerivatives:false`（预览用）时**不生成派生件**，照片照旧走原件 URL——
   * 预览要的是「排版对不对」，而 500 张首编码约 25 秒，不该让每次预览都卡这一下。
   * 此时 `stats.encoded === false`，界面据此把数字标成「预计」而不是「实际」。
   */
  const output = photos
    ? (options.encodeDerivatives === false
      ? { stats: outputDpi.planDerivatives({ design, photos, dpi: options.outputDpi }).stats, urlFor: (assetId) => `pp://media/${assetId}` }
      : outputDpi.prepareDerivatives({ design, photos, dpi: options.outputDpi }))
    : null
  /**
   * 记录 × 图层的照片 URL。`byRecord` 存的是 **assetId**（见 photo-library.prepareRows），
   * URL 在这里按档位决定：命中派生件用派生件，否则回原件。
   *
   * 非字符串一律**原样返回**（null / undefined）：design-layout 靠 `url !== null` 区分
   * 「该留白」与「该显示占位框」，改成统一字符串会把这个区分吃掉。
   */
  const photoUrlOf = (record, layer) => {
    const assetId = photos?.byRecord.get(record)?.[layer.bindColumn]
    if (typeof assetId !== 'string') return assetId
    return output ? output.urlFor(assetId, layer) : `pp://media/${assetId}`
  }
  // 每个实际印出的成品都需要自己的 SVG 效果 ID。图片资源和 CSS 仍只准备一次。
  const hasEffects = !!design.artboard.backgroundPaint || design.layers.some(layer => layer.visible && !layer.editorOnly && (layer.fillPaint || layer.shadow))
  const variable = design.layers.some(layer => layer.variable && layer.visible && !layer.editorOnly)
  const renderInstance = hasEffects || variable ? record => renderDesign(design, { ...renderOptions, geometryOnly: true, requirePhotos: true,
    photoUrl: layer => photoUrlOf(record, layer), photoStyle: layer => photos?.overrides?.get(record)?.[layer.id] || null }).html : () => rendered.html
  // 报告只描述会印出来的东西：参考框既不该计入图层数，也不该拿它的图片去拉低最低 dpi。
  const printed = design.layers.filter((layer) => !layer.editorOnly && (!template.overprint || layer.variable))
  const dpi = printed.filter((layer) => layer.visible && layer.opacity > 0 && layer.type === 'image' && !layer.variable)
    .map((layer) => imageDpi(layer, design.assets[layer.assetId]))
  return {
    ...rendered,
    renderInstance,
    info: { name: design.name, revision: design.revision, layerCount: printed.length, minDpi: dpi.length ? Math.min(...dpi) : null },
    output: output?.stats || null,
    // 固定图片烘焙统计（I-50）：`baked` 个带效果的固定图层已被替换成单张 PNG，
    // `pixels` 是这些 PNG 的像素数——**只嵌一份**，所以计入体积预估时要乘 1 而不是乘页数。
    bake: bake.stats,
  }
}

// 未知纸张的回退默认显式命名，不依赖数组顺序（顺序只管下拉展示）
const DEFAULT_PAGE_ID = 'a4-landscape'

/**
 * 纸张规格解析。**兼容两种存法**：
 * - 字符串 id（早期调用 / 单元测试）
 * - 对象 `{ id, w, h }`——模板里存的就是对象，且上传非标准比例底图时会存 `id: 'custom'`
 *
 * 早期只按字符串比对，导致传对象时永远匹配不上、静默回退成 A4 横版：
 * 竖版模板与自定义纸张都会被渲染成 297×210。此处按对象优先取真实尺寸。
 */
function pageSpec(pageSize) {
  if (pageSize && typeof pageSize === 'object') {
    const hit = PAGE_SIZES.find((p) => p.id === pageSize.id)
    if (hit) return hit
    const w = Number(pageSize.w)
    const h = Number(pageSize.h)
    if (w > 0 && h > 0) {
      return { id: pageSize.id || 'custom', name: pageSize.name || '自定义', w, h }
    }
  }
  return PAGE_SIZES.find((p) => p.id === pageSize)
    || PAGE_SIZES.find((p) => p.id === DEFAULT_PAGE_ID)
    || PAGE_SIZES[0]
}

/**
 * 版式解析（纯函数，模板页 / 渲染引擎 / 打印中心共用同一口径）。
 *
 * 三种版式：
 * - single：一记录一页，字段坐标相对整页。
 * - grid：底图在多联模式下代表「单个成品图」，用户给出成品尺寸（mm），
 *   系统按纸张算出能放几列几行，并把网格在纸张上居中（四周留边）。
 *   放不下 2 个成品时退回单页（enabled=false，附 reason 供 UI 提示）。
 * - fold（对折桌牌）：一页 = 一条记录 × 上下两个镜像半页，沿水平中线对折即成
 *   双面台签——不依赖打印机双面功能。半页即成品（宽=纸宽，高=纸高一半），
 *   无需成品尺寸输入；字段坐标相对半页，上联自动旋转 180°。
 */
function resolveLayout(layout, spec) {
  if (!layout || layout.mode === 'single') return { enabled: false }
  if (layout.mode === 'fold') {
    return {
      enabled: true,
      fold: true,
      cols: 1,
      rows: 2,
      itemW: spec.w, // 半页宽 = 纸宽（validateBatch 超宽估算的容器口径与渲染一致）
      itemH: spec.h / 2,
      offsetX: 0,
      offsetY: 0,
      perPage: 1, // 一页一条记录（上下联同内容互为镜像，不是两条记录）
      showCutMarks: false, // 只有折线，没有裁切线
    }
  }
  if (layout.mode !== 'grid') return { enabled: false }
  const itemW = Number(layout.itemW)
  const itemH = Number(layout.itemH)
  if (!(itemW > 0) || !(itemH > 0)) return { enabled: false, reason: '成品尺寸未填写' }
  const cols = Math.floor(spec.w / itemW)
  const rows = Math.floor(spec.h / itemH)
  if (cols < 1 || rows < 1 || cols * rows < 2) {
    return {
      enabled: false,
      // 回退必须带 reason：上层要把这句话透传到打印中心界面，
      // 否则「配了多联却按单页出片」对用户完全静默（纸张改小/成品改大就会触发）
      reason: `纸张 ${spec.w}×${spec.h}mm 放不下 2 个 ${Math.round(itemW)}×${Math.round(itemH)}mm 的成品，已按单页出片`,
    }
  }
  // 每页格数上限：成品尺寸被改到极小值时 cols*rows 会爆到 1e10 量级，
  // 页数报告与渲染循环都会失真（实测 itemW=0.001 → perPage 62370000000）
  const MAX_PER_PAGE = 400
  if (cols * rows > MAX_PER_PAGE) {
    return { enabled: false, reason: `每页将排 ${cols * rows} 个成品（上限 ${MAX_PER_PAGE}），成品尺寸可能过小，已按单页出片` }
  }
  return {
    enabled: true,
    cols,
    rows,
    itemW,
    itemH,
    offsetX: (spec.w - cols * itemW) / 2,
    offsetY: (spec.h - rows * itemH) / 2,
    perPage: cols * rows,
    showCutMarks: layout.showCutMarks !== false,
  }
}

/**
 * 底图 + 字段叠加 → 一份含 N 页的可打印 HTML。
 * withToolbar=true 时带浏览器打印工具条（供归档快照在浏览器里回看）；
 * Electron 内部打印/PDF 通道应传 false。
 *
 * 单页模式（默认）：一记录一页，字段坐标相对整页。
 * 多联模式：一页 M×N 格，一格一条记录；**字段坐标相对格子**，底图铺满每格，
 *           故同一套排版在每格重复——输出契约（页数 × 纸张）不变。
 * 对折模式（fold）：一记录一页，页内上下两个镜像半页，字段坐标相对半页。
 */
function buildHtml(template, records, options) {
  const render = prepareHtmlRenderer(template, options)
  return render(records, options?.reverse, options?.groups).html
}

function prepareHtmlRenderer(template, { withToolbar = true, preparedDesign, printOffset, side, mirror } = {}) {
  const spec = pageSpec(template.pageSize)
  const widthMm = spec.w
  const heightMm = spec.h
  const overprint = template.overprint === true
  const bgRel = overprint ? null : resolveBackgroundMedia(template.background)
  if (printOffset != null && ![printOffset.x, printOffset.y].every(n => Number.isFinite(n) && Math.abs(n) <= 20)) {
    throw new Error('打印校准偏移必须在 -20 到 20 毫米之间')
  }
  const shifted = printOffset && (printOffset.x !== 0 || printOffset.y !== 0)
  // 平移整张纸上的内容，不能逐格移动或在桌牌翻转后再移，否则上下联的偏移方向会相反。
  const page = content => shifted || side
    ? `<div class="page"><div class="sheet-content${side ? ' ' + side : ''}">${content}</div></div>`
    : `<div class="page">${content}</div>`
  const bg = bgRel ? inlineUrl(bgRel) : ''
  const fields = (template.fields || [])
    .filter((f) => f.column || f.key) // column 为权威属性，key 是旧版 UI 的存法（兼容读取）
    .map(f => ({ f, key: f.column || f.key, fontFamily: f.fontFamily, direction: fieldDirection(f), style: fieldStyle(f) }))
  const layout = resolveLayout(template.layout, spec)
  const designOutput = preparedDesign || prepareTemplateDesign(template)

  const fieldsHtml = (rec) => (designOutput.renderInstance ? designOutput.renderInstance(rec) : designOutput.html) + fields
    .map(({ f, key, direction, style }) => {
      if (!matchesCondition(f.when, rec)) return ''
      const value = rec[key]
      if (f.kind === 'qr') {
        const svg = qrSvg(f, value)
        const size = clampNum(f.qrSize, 8, 200, 20)
        return svg ? `<div class="pf" data-qr="true" style="${style}width:${size}mm;height:${size}mm;">${svg}</div>` : ''
      }
      if (usesFit(f)) {
        const fit = fitField(f, value, layout.enabled ? layout.itemW : widthMm, layout.enabled ? layout.itemH : heightMm)
        style = fieldStyle(f, fit)
        if (direction === 'horizontal') return '<div class="pf" style="' + style + '">' + fit.lines.map(line => escapeHtml(line)).join('<br>') + '</div>'
      }
      const content = direction === 'horizontal' ? escapeHtml(value) : `<span class="field-vertical">${graphemes(value).map(char => `<span class="field-glyph"><span class="${direction}">${escapeHtml(char)}</span></span>`).join('')}</span>`
      return `<div class="pf" style="${style}">${content}</div>`
    })
    .join('')

  function renderPages(records) {
    if (layout.enabled && layout.fold) {
      // 对折桌牌：上联旋转 180°（对折后从背面读是正的），下联正排，中线画折线。
      // 上下联同一条记录——打印后沿折线对折，两面都能读
      return records.map((rec) => page(
          `<div class="fold-half flip">${fieldsHtml(rec)}</div>`
          + `<div class="fold-half">${fieldsHtml(rec)}</div>`
          + (overprint ? '' : '<div class="fold-line"></div>')
      ))
    }
    if (layout.enabled) {
      const chunks = []
      for (let i = 0; i < records.length; i += layout.perPage) {
        chunks.push(records.slice(i, i + layout.perPage))
      }
      // 只渲染「有记录」的格子：空格子若铺上底图会印出空白卡片；
      // 每格位置仍由自身序号推出，所以末页不满时位置依然正确
      return chunks.map((chunk) => {
        const cells = chunk.map((rec, k) => {
          const col = k % layout.cols, row = Math.floor(k / layout.cols)
          const cx = layout.offsetX + (mirror === 'x' ? layout.cols - 1 - col : col) * layout.itemW
          const cy = layout.offsetY + (mirror === 'y' ? layout.rows - 1 - row : row) * layout.itemH
          return `<div class="cell${layout.showCutMarks && !overprint ? ' cut' : ''}" style="`
            + `left:${cx}mm;top:${cy}mm;width:${layout.itemW}mm;height:${layout.itemH}mm;`
            + `">${fieldsHtml(rec)}</div>`
        })
        return page(cells.join(''))
      })
    }
    return records.map((rec) => page(fieldsHtml(rec)))
  }

  // 只内联本模板实际用到的字体：全部内联会让单份 HTML 随字体库无限膨胀（实测 16MB/份）
  const usedFamilies = [...new Set([...fields.map((f) => f.fontFamily), ...(overprint ? [] : designOutput.fontFamilies)].filter(Boolean))]
  const fontCss = fontFaceCss(usedFamilies)
  // 正反面共用纸型和分页样式，各自的底图、字体和设计图层独立。
  const sideCss = [
    fontCss || '', designOutput.css || '',
    !bg ? '' : layout.enabled
      ? `${side ? '.' + side + ' ' : ''}.cell { background-image: url('${bg}'); }`
      : `${side ? '.' + side : shifted ? '.sheet-content' : '.page'} { background-image: url('${bg}'); background-size: 100% 100%; }`,
  ].join('\n')
  if (side === 'back') return records => ({ pages: renderPages(records), sideCss })
  const head = [
    '<!DOCTYPE html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n',
    `<title>${escapeHtml(template.name || '打印预览')}</title>\n<style>\n`,
    sideCss + '\n',
    `@page { size: ${widthMm}mm ${heightMm}mm; margin: 0; }\n`,
    '* { box-sizing: border-box; }\n',
    'body { margin: 0; background: #f0f0f0; }\n',
    // 无工具条 = Electron 预览/打印路径：关闭内部滚动。毫米换算的亚像素累加会先触发
    // 竖向滚动条 → 吃宽度 → 触发横向滚动条 → 互锁裁边；预览滚动由外层容器负责
    withToolbar ? '' : 'html { overflow: hidden; }\n',
    '.page { position: relative; ',
    `width: ${widthMm}mm; height: ${heightMm}mm; `,
    'background-repeat: no-repeat; page-break-after: always; overflow: hidden; }\n',
    shifted || side ? `.sheet-content { position: absolute; width: 100%; height: 100%; left: ${printOffset?.x || 0}mm; top: ${printOffset?.y || 0}mm; background-repeat: no-repeat; overflow: hidden; }\n` : '',
    '.page:last-child { page-break-after: auto; }\n',
    // 多联格子：底图铺满一格，字段以格子为定位参照系（.cell 是 absolute，成为 .pf 的包含块）。
    // 底图放在 .cell 类里（只写一次），而非逐格内联，避免大图在多页多格时重复膨胀 HTML。
    '.cell { position: absolute; overflow: hidden; background-repeat: no-repeat; '
      + 'background-size: 100% 100%;'
      + ' }\n',
    // 裁切线：格边虚线，仅供手工裁切对位（0.2mm 极细，裁掉即不可见）
    '.cell.cut { outline: 0.2mm dashed rgba(0,0,0,0.35); outline-offset: -0.2mm; }\n',
    // 对折桌牌：上下两个半页，上联倒置；fold-line 为折线（对折参考，不裁切）
    '.fold-half { position: absolute; left: 0; width: 100%; height: 50%; overflow: hidden; '
      + 'background-repeat: no-repeat; background-size: 100% 100%;'
      + (layout.enabled && layout.fold && bg ? ` background-image: url('${bg}');` : '')
      + ' }\n',
    '.fold-half.flip { top: 0; transform: rotate(180deg); }\n',
    '.fold-half:not(.flip) { top: 50%; }\n',
    '.fold-line { position: absolute; left: 0; top: 50%; width: 100%; '
      + 'border-top: 0.3mm dashed rgba(0,0,0,0.35); }\n',
    '.pf { position: absolute; white-space: nowrap; }\n',
    '.field-vertical { display:inline-flex; flex-direction:column; vertical-align:top; } .field-glyph { display:flex; align-items:center; justify-content:center; width:1em; height:1em; line-height:1; } .field-glyph > span { display:block; } .field-glyph > .vertical-left { transform:rotate(-90deg); } .field-glyph > .vertical-right { transform:rotate(90deg); }\n',
    '@media print { body { background: #fff; } .no-print { display: none !important; } }\n',
    '</style>\n</head>\n<body>\n',
    withToolbar
      ? '<div class="no-print" style="padding:12px;font:13px/1.6 system-ui;'
        + 'background:#fff8e1;color:#8a6d00;border-bottom:1px solid #ffe082;">'
        + '<button onclick="window.print()" style="margin-right:12px;padding:4px 14px;'
        + 'cursor:pointer;border:1px solid #8a6d00;border-radius:6px;background:#fff;'
        + 'color:#8a6d00;">打印</button>'
        + '请在打印对话框中选择「缩放 = 100%」（或「实际大小」），'
        + '并关闭页眉页脚，否则位置会偏移。'
        + '</div>\n'
      : '',
  ].join('')
  return (records, reverse, groups) => {
    const pages = groups ? groups.flatMap(g => renderPages(g.rows.map(i => records[i]))) : renderPages(records)
    if (side === 'front' && reverse?.pages.length !== pages.length) throw Error('正反面页数不一致')
    const body = reverse ? pages.map((p, i) => p + reverse.pages[i]).join('') : pages.join('')
    const combined = reverse ? head.replace('</style>', () => reverse.sideCss + '\n</style>') : head
    const archiveFonts = withToolbar && combined.includes('pp://media/builtin-fonts/')
    const pageHead = archiveFonts ? require('./builtin-fonts.cjs').embedArchiveFonts(combined, body) : combined
    return { head: pageHead, body, html: pageHead + body + '\n</body>\n</html>' }
  }
}

module.exports = {
  escapeHtml,
  mediaUrl,
  fieldStyle,
  fontFaceCss,
  pageSpec,
  resolveLayout,
  resolveTemplateDesign,
  prepareTemplateDesign,
  prepareHtmlRenderer,
  buildHtml,
}
