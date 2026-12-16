import { reactive } from 'vue'
import { bounds } from '../../electron/design-editor.cjs'

// 共享本次编辑会话中的显示偏好，不写入模板、工程或出片数据。
export const printGuides = reactive({ enabled: false, safe: 5, bleed: 3, margin: 0, binding: 0, side: 'left' })

export function printInsets(size, prefs = printGuides) {
  if (!prefs.enabled || !size) return null
  const { safe, bleed, margin, binding, side } = prefs
  if (![safe, bleed, margin, binding].every(n => Number.isFinite(n) && n >= 0)) return null
  const inset = { left: safe, right: safe, top: safe, bottom: safe }
  inset[side] += binding
  if (Math.max(inset.left + inset.right, margin * 2) >= size.w ||
      Math.max(inset.top + inset.bottom, margin * 2) >= size.h || bleed > Math.min(size.w, size.h) / 2) return null
  return { ...inset, bleed, margin }
}

export function exceedsSafeArea(box, size, inset) {
  return box.x < inset.left - 0.01 || box.y < inset.top - 0.01 ||
    box.x + box.w > size.w - inset.right + 0.01 || box.y + box.h > size.h - inset.bottom + 0.01
}

export function unsafeLayerNames(design, inset, overprint = false) {
  if (!inset || !design) return []
  const board = design.artboard
  return design.layers.filter(layer => {
    if (!layer.visible || layer.editorOnly || !layer.opacity || !['image', 'text'].includes(layer.type)) return false
    if (overprint && !layer.variable) return false
    const box = bounds(layer)
    // 满版背景通常有意铺到四边，避免每张底图都报警。
    if (layer.type === 'image' && !layer.variable && box.x <= 0 && box.y <= 0 && box.x + box.w >= board.w && box.y + box.h >= board.h) return false
    return exceedsSafeArea(box, board, inset)
  }).map(layer => layer.name)
}
