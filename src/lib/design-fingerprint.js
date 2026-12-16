import { computed } from 'vue'

// 对象的键顺序不代表内容变化，图层和渐变色标的数组顺序则有意义。
function ordered(value) {
  if (!value || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(ordered)
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])]))
}

// 保持与既有草稿的 JSON 完全一致。保存时主进程会更新身份、版本和时间。
export function fingerprint(doc, layers = ordered(doc.layers), assets = ordered(doc.assets)) {
  const { id, revision, createdAt, updatedAt, ...content } = doc
  return JSON.stringify(Object.fromEntries(Object.keys(content).sort().map(key => {
    if (key === 'layers') return [key, layers]
    if (key === 'assets') return [key, assets]
    return [key, ordered(content[key])]
  })))
}

// 调画布尺寸时沿用已排序的图层和素材。拖动只重新读取发生变化的图层，
// 同时保留对图层内嵌属性（裁切、渐变等）的响应式追踪。
export function useDesignFingerprint(design) {
  const layerParts = computed(() => design.value.layers.map(layer => computed(() => ordered(layer))))
  const layers = computed(() => layerParts.value.map(part => part.value))
  const assets = computed(() => ordered(design.value.assets))
  return computed(() => fingerprint(design.value, layers.value, assets.value))
}
