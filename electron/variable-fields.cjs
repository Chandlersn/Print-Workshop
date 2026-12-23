// 模板画布、出片预检和正式渲染共用。条件只读取同一行的列，不执行表达式。
const qrcode = require('qrcode-generator')
qrcode.stringToBytes = qrcode.stringToBytesFuncs['UTF-8']
const operators = { eq: '等于', ne: '不等于', contains: '包含', empty: '为空', filled: '不为空' }

function validateCondition(rule, columns) {
  if (rule == null) return
  if (!Object.hasOwn(operators, rule.op) || typeof rule.column !== 'string' || !rule.column ||
      (columns && !columns.some(c => c.key === rule.column))) throw Error('请检查显示条件中的名单列和判断方式')
  if (!['empty', 'filled'].includes(rule.op) && (typeof rule.value !== 'string' || !rule.value.trim())) {
    throw Error('请填写条件值，或选择「为空」「不为空」')
  }
}

function matchesCondition(rule, record) {
  if (rule == null) return true
  if (!record || !Object.hasOwn(record, rule.column)) return rule.op === 'empty'
  const text = String(record[rule.column] ?? '').trim()
  const target = String(rule.value ?? '').trim()
  switch (rule.op) {
    case 'eq': return text === target
    case 'ne': return text !== target
    case 'contains': return !!target && text.includes(target)
    case 'empty': return !text
    case 'filled': return !!text
    default: return false
  }
}

function qrBox(field, w, h) {
  const size = field.qrSize ?? 20
  if (!Number.isFinite(size) || size < 8 || size > 200) throw Error('二维码边长须为 8 至 200 mm')
  const left = w * field.x / 100 - size * (field.align === 'center' ? .5 : field.align === 'right' ? 1 : 0)
  const top = h * field.y / 100
  return { left, top, right: left + size, bottom: top + size,
    overflow: left < -.01 || top < -.01 || left + size > w + .01 || top + size > h + .01 }
}

// 补打核对和实际编码使用同一份内容。空值连同前缀一起留白。
function qrPayload(field, value) {
  const text = String(value ?? '').trim()
  return text ? String(field.qrPrefix || '') + text : ''
}

// 保留四个模块的白色静区。SVG 只拼接整数坐标，与名单原文完全分离。
function qrSvg(field, value) {
  const payload = qrPayload(field, value)
  if (!payload) return ''
  if (payload.length > 2300 || qrcode.stringToBytes(payload).length > 2300) throw Error('二维码内容超过 2300 字节，请缩短字段或前缀')
  const code = qrcode(0, 'M')
  code.addData(payload, 'Byte')
  code.make()
  const n = code.getModuleCount()
  const path = []
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n;) {
      if (!code.isDark(y, x)) { x++; continue }
      const start = x++
      while (x < n && code.isDark(y, x)) x++
      path.push(`M${start + 4} ${y + 4}h${x - start}v1H${start + 4}z`)
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n+8} ${n+8}" width="100%" height="100%" style="display:block" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="white"/><path fill="black" d="${path.join('')}"/></svg>`
}
module.exports = { operators, validateCondition, matchesCondition, qrBox, qrPayload, qrSvg }
