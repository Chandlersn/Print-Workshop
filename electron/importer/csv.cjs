/**
 * CSV 导入：多编码检测 + RFC 4180 引号规则。
 * 编码策略：BOM 判定 → UTF-8 严格模式探测 → GBK 回退 → latin1 兜底。
 * （Node 内置全量 ICU，TextDecoder('gbk') 可用，零额外依赖）
 */
const { LIMITS, assertDimensions } = require('./limits.cjs')

function decodeBuffer(buf) {
  // UTF-8 BOM
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(buf.subarray(3))
  }
  // UTF-16 LE BOM（Excel 导出的 Unicode CSV 常见）
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(buf.subarray(2))
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(buf.subarray(2))
  }
  // 严格 UTF-8：非法字节序列即判非 UTF-8
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf)
  } catch {
    // fallthrough
  }
  try {
    return new TextDecoder('gbk').decode(buf)
  } catch {
    return new TextDecoder('latin1').decode(buf)
  }
}

// Excel 的 Unicode 文本常用制表符。只查看表头中引号外的分隔符，逗号优先。
function headerDelimiter(text) {
  let quoted = false, tab = false, started = false
  for (const ch of text) {
    if (ch === '"') quoted = !quoted
    if (quoted) continue
    if (ch === ',') return ','
    if (ch === '\t') tab = true
    if (ch === '\r' || ch === '\n') {
      if (started) break
      tab = false
    } else if (ch !== ' ' && ch !== '\t') started = true
  }
  return tab ? '\t' : ','
}

/**
 * RFC 4180 状态机解析：支持引号字段、内嵌逗号/换行、双引号转义。
 * 返回二维字符串数组（网格），不做表头假设。
 */
function parseCsvGrid(text, limits = LIMITS) {
  const directive = /^sep=([,;\t|])(?:\r\n?|\n)/i.exec(text)
  const delimiter = directive ? directive[1] : headerDelimiter(text)
  const grid = []
  let row = []
  let field = ''
  let inQuotes = false
  let i = directive?.[0].length || 0
  let width = 0

  const pushField = () => {
    if (row.length >= limits.cols) throw new Error(`CSV 超过 ${limits.cols} 列上限，请先裁剪。`)
    row.push(field)
    field = ''
  }
  const pushRow = () => {
    pushField()
    if (row.some(c => c.trim() !== '')) {
      width = Math.max(width, row.length)
      assertDimensions('CSV', grid.length + 1, width, 0, limits)
      grid.push(row)
    }
    row = []
  }
  const checkLength = () => {
    if (field.length > limits.cellChars) {
      throw new Error(`CSV 第 ${grid.length + 1} 条记录有超长单元格（超过 ${limits.cellChars} 字符），请检查引号或拆分内容。`)
    }
  }

  while (i < text.length) {
    checkLength()
    const ch = text[i]

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue }
        inQuotes = false; i += 1; continue
      }
      // 引号内换行规范化 CRLF/CR → LF：Windows 导出的 CSV 全文 CRLF，
      // 若原样保留会把 \r 混进单元格数据（打印渲染/比对都会带隐性回车）
      if (ch === '\r') {
        field += '\n'
        i += (text[i + 1] === '\n') ? 2 : 1
        continue
      }
      field += ch; i += 1
      continue
    }

    if (ch === '"' && field === '') { inQuotes = true; i += 1; continue }
    if (ch === delimiter) { pushField(); i += 1; continue }
    if (ch === '\r') {
      if (text[i + 1] === '\n') { pushRow(); i += 2 } else { pushRow(); i += 1 }
      continue
    }
    if (ch === '\n') { pushRow(); i += 1; continue }
    field += ch; i += 1
  }

  // 末尾无换行的最后一段
  if (inQuotes) throw new Error(`CSV 第 ${grid.length + 1} 条记录的双引号未闭合，请检查后重新导入。`)
  checkLength()
  if (field !== '' || row.length > 0) pushRow()

  // 数据行比表头宽时，缺失的表头按空表头处理，保留右侧原值。
  if (grid.length) while (grid[0].length < width) grid[0].push('')
  return grid
}

function importCsv(filePath, fs) {
  if (fs.statSync(filePath).size > LIMITS.bytes) throw new Error('CSV 文件超过大小上限（64 MB），请先拆分。')
  const buf = fs.readFileSync(filePath)
  const text = decodeBuffer(buf)
  const grid = parseCsvGrid(text)
  if (grid.length === 0) {
    throw new Error('CSV 文件为空或无法解析出有效行')
  }
  return grid
}

module.exports = { decodeBuffer, parseCsvGrid, importCsv }
