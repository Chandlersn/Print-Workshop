const { fitField } = require('../../electron/field-fit.cjs')
const { matchesCondition, qrBox } = require('../../electron/variable-fields.cjs')
const { isPlaceholder } = require('../../electron/placeholder.cjs')

// One immutable input snapshot per open dialog. Changing the duplicate key
// only rebuilds the duplicate groups, preserving layout and photo findings.
function createReview(ds, tpl, indexes, photos, measure) {
  const columns = new Map(ds.columns.map(c => [c.key, c]))
  const fields = (tpl.fields || []).filter(f => f.column || f.key)
  const layouts = fields.map(() => new Map())
  const findings = new Map(), longest = new Map()
  const { w, h } = photos.itemSize
  let position = 0
  function inspect(row) {
    const rec = ds.rows[row]
    const add = (row, key, kind, message) => {
      if (!findings.has(row)) findings.set(row, [])
      findings.get(row).push({ row, key, kind, message })
    }
    const rects = []
    for (let i = 0; i < fields.length; i++) {
      const field = fields[i]
      const key = field.column || field.key
      if (field.when && !columns.has(field.when.column)) { add(row, key, '绑定', '显示条件引用的列已不存在'); continue }
      if (!matchesCondition(field.when, rec)) continue
      const text = String(rec[key] ?? '').trim()
      if (columns.get(key)?.printOn !== true) { add(row, key, '绑定', columns.has(key) ? '未启用打印' : '缺少对应列'); continue }
      if (!text) { add(row, key, '空值', '字段未填写'); continue }
      if (isPlaceholder(text)) add(row, key, '占位', '疑似占位内容')
      const cache = layouts[i]
      let r = cache.get(text)
      if (!r) {
        r = field.kind === 'qr' ? qrBox(field, w, h) : fitField(field, text, w, h, measure)
        if (cache.size < 128 && text.length <= 256) cache.set(text, r)
      }
      if (r.overflow) add(row, key, '越界', field.kind === 'qr' ? '二维码超出成品边界' : '可能超出文字框或成品边界')
      if ((longest.get(key)?.length || 0) < text.length) longest.set(key, { length: text.length, row })
      for (const [other, b] of rects) {
        if (Math.min(r.right, b.right) - Math.max(r.left, b.left) > .3 &&
            Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top) > .3)
          add(row, key, '重叠', '与「' + other + '」的文字区域可能重叠')
      }
      rects.push([key, r])
    }
  }

  function advance(count) {
    const end = Math.min(position + count, indexes.length)
    while (position < end) inspect(indexes[position++])
    return position
  }

  function result(uniqueKey) {
    if (position !== indexes.length) throw Error('预检尚未完成')
    const problems = [], seen = new Map()
    const add = (row, key, kind, message) => problems.push({ row, key, kind, message })
    for (const row of indexes) {
      const rec = ds.rows[row]
      const value = uniqueKey ? String(rec[uniqueKey] ?? '').trim() : JSON.stringify(ds.columns.map(c => rec[c.key] ?? ''))
      if (!value) add(row, uniqueKey, '空值', '唯一字段为空')
      else {
        const match = seen.get(value)
        if (!match) seen.set(value, { row })
        else {
          const note = uniqueKey ? '唯一字段重复' : '整行内容相同'
          if (!match.flagged) add(match.row, uniqueKey, '重复', note + '，与第 ' + (row + 1) + ' 行重复')
          match.flagged = true
          add(row, uniqueKey, '重复', note + '，与第 ' + (match.row + 1) + ' 行重复')
        }
      }
      const items = findings.get(row)
      if (items) for (const item of items) problems.push(item)
    }
    const labels = { ambiguous: '存在多张候选照片', broken: '照片损坏', missing: '没有匹配照片', invalid: '照片不可用' }
    for (const item of photos.issues) add(item.rowIndex, photos.photoColumn, '照片', item.reason || labels[item.status] || item.status)
    for (const row of photos.blankPhotoRows) add(row, photos.photoColumn, '照片', '照片将留白')
    for (const item of photos.warnings) add(item.rowIndex, photos.photoColumn, '照片', item.reasons.join('、'))
    problems.sort((a, b) => a.row - b.row)
    const affected = new Set(problems.map(item => item.row))
    const samples = new Set([indexes[0], indexes[Math.floor(indexes.length / 2)], indexes.at(-1), ...Array.from(longest.values(), item => item.row)])
    return { problems, samples: [...samples].filter(Number.isInteger), clean: indexes.filter(i => !affected.has(i)) }
  }
  return { advance, result }
}

function reviewBatch(ds, tpl, indexes, photos, uniqueKey, measure) {
  const scan = createReview(ds, tpl, indexes, photos, measure)
  scan.advance(indexes.length)
  return scan.result(uniqueKey)
}

function reviewCsv(problems) {
  const cell = v => {
    const text = String(v ?? '')
    return '"' + (/^\s*[=+\-@]/.test(text) ? "'" : '') + text.replace(/"/g, '""') + '"'
  }
  return '\ufeff名单行号,字段,问题,说明\r\n' + problems.map(p => [p.row + 1, p.key, p.kind, p.message].map(cell).join(',')).join('\r\n')
}
module.exports = { createReview, reviewBatch, reviewCsv }
