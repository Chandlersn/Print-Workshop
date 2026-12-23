'use strict'
const { fieldDirection, graphemes } = require('./field-text.cjs')
const MM = 25.4 / 72
const clamp = (v, min, max, fallback) => Number.isFinite(+v) ? Math.max(min, Math.min(max, +v)) : fallback
const em = ch => /[^\x00-\xff]/u.test(ch) ? 1 : /[MW@%&]/.test(ch) ? 1 : /[il|.!' ,:;]/.test(ch) ? .34 : /[A-Z]/.test(ch) ? .75 : .61

// 单行由字形宽度序列和字数决定字号。仅复用测量，姓名、考号等原文始终独立。
function fitKey(field, value) {
  if (field.fitMode === 'wrap') return value
  const glyphs = graphemes(value)
  return fieldDirection(field) === 'horizontal' ? glyphs.map(em).join(',') : glyphs.length
}

function fitText(value) { return String(value ?? '').replace(/\s+/gu, ' ').trim() }

// Use the same breakpoints and sizes on the canvas, in archives and in headless output.
// An optional browser probe measures the final lines in the selected font for inspection.
function fitField(f, value, width, height, measure) {
  const vertical = fieldDirection(f) !== 'horizontal'
  const text = fitText(value)
  const glyphs = graphemes(text)
  const factor = f.align === 'center' ? .5 : f.align === 'right' ? 1 : 0
  const x = width * clamp(f.x, 0, 100, 0) / 100, y = height * clamp(f.y, 0, 100, 0) / 100
  const remaining = factor === .5 ? 2 * Math.min(x, width - x) : factor ? x : width - x
  const limit = Math.min(remaining, +f.boxWidth > 0 ? width * +f.boxWidth / 100 : width)
  const depth = Math.min(height - y, +f.boxHeight > 0 ? height * +f.boxHeight / 100 : height)
  const mode = ['shrink', 'wrap'].includes(f.fitMode) ? f.fitMode : 'fixed'
  const wrap = mode === 'wrap' && !vertical
  const maxLines = wrap ? Math.floor(clamp(f.maxLines, 1, 12, 2)) : 1
  const base = clamp(f.fontSize, 1, 500, 12)
  const min = mode === 'fixed' ? base : clamp(f.minFontSize, 1, base, Math.min(base, 9))
  const spacing = vertical ? 0 : clamp(f.tracking, 0, 20, 0)
  const advances = vertical ? [] : glyphs.map(em)
  function layout(size, probe) {
    let line = '', advance = 0, widest = 0, count = 0
    const lines = []
    const flush = () => {
      const actual = probe && line ? probe(line, size, f) * MM + count * spacing * MM : advance
      widest = Math.max(widest, actual)
      lines.push(line)
      advance = 0
      count = 0
      line = ''
    }
    if (vertical) {
      widest = size * MM
      lines.push(text)
    } else {
      for (let i = 0; i < glyphs.length; i++) {
        const step = (advances[i] * size + spacing) * MM
        if (wrap && line && lines.length < maxLines - 1 && advance + step > limit + 1e-6) flush()
        if (!line && glyphs[i] === ' ') continue
        count++
        line += glyphs[i]
        advance += step
      }
      flush()
    }
    const h = size * MM * (vertical ? glyphs.length : lines.length * 1.2)
    const left = x - widest * factor
    return { size, lines, spacing, left, top: y, right: left + widest, bottom: y + h,
      overflow: widest > limit + .001 || h > depth + .001 }
  }
  let size = base
  if (min < base && layout(size).overflow) {
    let lo = Math.ceil(min * 10), hi = Math.floor(base * 10)
    size = min
    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2)
      if (layout(mid / 10).overflow) hi = mid - 1
      else { size = mid / 10; lo = mid + 1 }
    }
  }
  return layout(size, measure)
}
function usesFit(f) { return ['shrink', 'wrap'].includes(f.fitMode) || +f.tracking > 0 }
module.exports = { fitField, usesFit, fitKey, fitText }
