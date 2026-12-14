const { assertDimensions } = require('./importer/limits.cjs')

// Match on an explicit stable business key. Never guess an identity from row order.
function indexRows(rows, key, source) {
  const result = new Map()
  rows.forEach((row, i) => {
    const value = String(row[key] ?? '').trim()
    if (!value) throw new Error(`${source}第 ${i + 1} 条的「${key}」为空，无法确定人员`)
    if (result.has(value)) throw new Error(`${source}第 ${result.get(value) + 1}、${i + 1} 条「${key}」重复，请选择唯一字段`)
    result.set(value, i)
  })
  return result
}

function planMerge(ds, incoming, key, { replaceEmpty = false } = {}) {
  const columns = ds.columns.map(c => c.key)
  const keys = incoming.columns.map(c => c.key)
  if (!columns.includes(key) || !keys.includes(key)) throw new Error('两份表格都需要包含所选唯一字段')
  if (!incoming.rows.length) throw new Error('更新表中没有记录')
  const old = indexRows(ds.rows, key, '原名单')
  const next = indexRows(incoming.rows, key, '更新表')
  const common = columns.filter(k => k !== key && keys.includes(k))
  const extra = keys.filter(k => !columns.includes(k))
  if (!common.length && extra.length) throw new Error('除唯一字段外没有匹配的列，请检查表头')
  let added = 0, modified = 0, unchanged = 0, absent = 0
  const examples = { added: [], modified: [], absent: [] }
  const rows = [], ids = [], changed = []
  for (const [value, i] of old) {
    const row = ds.rows[i], id = ds.recordIds[i]
    if (!next.has(value)) {
      absent++
      if (examples.absent.length < 10) examples.absent.push(value)
      rows.push(row)
    } else {
      const update = incoming.rows[next.get(value)]
      const fields = common.filter(k => row[k] !== update[k] && (replaceEmpty === true || update[k].trim()))
      if (fields.length) {
        const output = { ...row }
        for (const k of fields) output[k] = update[k]
        rows.push(output)
        changed.push(id)
        modified++
        if (examples.modified.length < 10) examples.modified.push({ value, changes: fields.slice(0,8).map(k =>
          ({ key:k, before:row[k].slice(0,100), after:update[k].slice(0,100) })) })
      } else { unchanged++; rows.push(row) }
    }
    ids.push(id)
  }
  for (const [value, i] of next) {
    if (old.has(value)) continue
    added++
    if (examples.added.length < 10) examples.added.push(value)
    rows.push(Object.fromEntries(columns.map(k => [k, Object.hasOwn(incoming.rows[i], k) ? incoming.rows[i][k] : ''])))
    ids.push(incoming.recordIds[i])
    changed.push(incoming.recordIds[i])
  }
  assertDimensions('更新后名单', rows.length, columns.length)
  return { rows, ids, changed, report: { added, modified, unchanged, absent, examples, extra, common } }
}
module.exports = { planMerge }
