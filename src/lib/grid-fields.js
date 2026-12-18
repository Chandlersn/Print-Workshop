import { computed } from 'vue'
import { fitField, fitKey } from '../../electron/field-fit.cjs'
import { matchesCondition } from '../../electron/variable-fields.cjs'

// 把每个人的内容和共享的几何属性分开。移动字段只更新该字段的规则，
// 仅在换行点发生变化时才重新写入内容。
export function useGridFields(records, fields, dimensions, ptToPx) {
  const content = computed(() => {
    const columns = fields.value.map(item => ({ ...item, groups:new Map(), examples:[] }))
    const cells = records.value.map(record => {
      const row = record?.row
      const values = columns.map(({ field, fit, stale, groups, examples }, i) => {
        const raw = String(row?.[field.column || field.key] ?? '').trim()
        const value = raw || (!record && field.kind !== 'qr' ? field.label || '' : '')
        const text = fit ? value.replace(/\s+/gu, ' ').trim() : value
        let group = -1
        if (fit) {
          const key = fitKey(field, text)
          if (!groups.has(key)) {
            groups.set(key, examples.length)
            examples.push(text)
          }
          group = groups.get(key)
        }
        return {
          text, group, hidden:!!record && (!raw || !matchesCondition(field.when, row)),
          classes:{ nodata:!stale && !raw, [`fit-${i}-${group}`]:fit },
        }
      })
      return { record, values }
    })
    return { columns, cells }
  })
  const layout = computed(() => {
    const { w, h } = dimensions.value
    return content.value.columns.map(({ field, examples }) => examples.map(value => fitField(field, value, w, h)))
  })
  const css = computed(() => content.value.columns.map(({ field }, i) => {
    const fonts = layout.value[i].map((fit, group) =>
      `.fit-${i}-${group}{font-size:${ptToPx(fit.size)}px;letter-spacing:${fit.spacing ? ptToPx(fit.spacing) + 'px' : 'normal'}}`)
    return `.canvas-grid .grid-field-${i}{left:${Number(field.x)}%;top:${Number(field.y)}%}` + fonts.join('')
  }))
  const cells = computed(() => {
    const { columns, cells } = content.value
    if (!columns.some(c => c.fit && c.field.fitMode === 'wrap')) return cells
    return cells.map(cell => ({ ...cell, values:cell.values.map((value, i) =>
      columns[i].field.fitMode === 'wrap' && value.group >= 0
        ? { ...value, text:layout.value[i][value.group].lines.join('\n') } : value) }))
  })
  return { cells, css }
}
