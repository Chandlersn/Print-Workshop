<script setup>
import { computed, getCurrentInstance, ref, toRaw, watch, watchPostEffect } from 'vue'
import { renderDesign, normalizeFamily, linearEndpoints } from '../../electron/design-layout.cjs'
// 渲染抛的是本地错误（不经过 IPC），同样要走同一份整理逻辑（I-48）
import { toUserMessage } from '../../electron/user-error.cjs'

const props = defineProps({
  design: { type: Object, required: true },
  width: { type: Number, required: true },
  height: { type: Number, default: null },
  /**
   * 是否渲染「仅编辑可见」的图层（参考框这类对齐用标注）。
   *
   * **默认 false，且必须保持默认**：本组件同时被模板页的成品预览复用，
   * 那里看到的就该是印出来的样子。只有底图编辑器画布显式传 true。
   * 默认值就是安全值——漏传的后果是「参考框不显示」，而不是「参考框被当成成品预览」。
   */
  showEditorOnly: { type: Boolean, default: false },
  checkAssets: Boolean,
  photos: { type: Object, default: () => ({}) },
  photoStyles: { type: Object, default: () => ({}) },
})
const emit = defineEmits(['error'])
const prefix = `design-surface-${getCurrentInstance().uid}`
const assetUrl = (asset) => `pp://media/${asset.path.split('/').map(encodeURIComponent).join('/')}`
const checkedAssets = new Set()
// 只有主画布需要检查图片加载情况。多联格子和导航图共用相同的原件。
if (props.checkAssets) watch(() => Object.values(props.design.assets || {}).map(assetUrl).join('\n'), () => {
  // Artwork images use CSS backgrounds. Check source loading explicitly because their errors do not bubble.
  for (const asset of Object.values(props.design.assets || {})) {
    const url = assetUrl(asset)
    if (checkedAssets.has(url)) continue
    checkedAssets.add(url)
    const picture = new Image()
    picture.onerror = () => {
      checkedAssets.delete(url)
      if (Object.values(props.design.assets || {}).some(item => assetUrl(item) === url)) {
        emit('error', `图片“${asset.name}”无法加载，请检查工程素材是否完整。`)
      }
    }
    picture.src = url
  }
}, { immediate: true })
const content = computed(() => {
  try {
    // 图层全用绝对毫米坐标。编辑时宽高交给外框，调整时不必重建整段 HTML。
    const doc = props.design, board = doc.artboard
    const fluid = props.showEditorOnly
    const source = fluid ? { ...doc, artboard: {
      ...toRaw(board), background: board.background, backgroundPaint: board.backgroundPaint,
    } } : doc
    return renderDesign(source, {
      fluidArtboard: fluid,
      classPrefix: prefix,
      assetUrl,
      fontFamily: normalizeFamily,
      includeEditorOnly: props.showEditorOnly,
      showPhotoPlaceholder: true,
      photoUrl: layer => props.showEditorOnly ? (props.photos[layer.bindColumn] || undefined) : (props.photos[layer.bindColumn] || null),
      photoStyle: layer => props.showEditorOnly ? null : (props.photoStyles[layer.id] || null),
    })
  } catch (err) {
    return { html: '', css: '', error: toUserMessage(err, '这张底图无法显示，工程数据可能已损坏。') }
  }
})
// 宽高比只影响背景渐变端点。使用出片引擎的同一算法，保留全部图层和图片节点。
const artwork = ref(null)
watchPostEffect(() => {
  if (!props.showEditorOnly || content.value.error) return
  const { w, h, backgroundPaint } = props.design.artboard
  if (!backgroundPaint) return
  const svg = artwork.value?.querySelector(`.${prefix}-board-paint`)
  if (!svg) return
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`)
  const rect = svg.querySelector('rect'), gradient = svg.querySelector('linearGradient')
  rect.setAttribute('width', w)
  rect.setAttribute('height', h)
  for (const [key, value] of Object.entries(linearEndpoints(w, h, backgroundPaint.angle))) gradient.setAttribute(key, value)
})
const scale = computed(() => props.width / (props.design.artboard.w * 96 / 25.4))
const surfaceStyle = computed(() => ({
  width: `${props.design.artboard.w}mm`,
  height: `${props.design.artboard.h}mm`,
  transform: `scale(${scale.value})`,
}))
</script>

<template>
  <div class="design-surface" :style="height ? { height: `${height}px` } : {}" aria-hidden="true">
    <component :is="'style'">{{ content.css }}</component>
    <div ref="artwork" class="design-surface-content" :style="surfaceStyle" v-html="content.html"></div>
    <span v-if="content.error" class="design-surface-error">{{ content.error }}</span>
  </div>
</template>

<style scoped>
.design-surface { position: absolute; inset: 0; overflow: hidden; pointer-events: none; }
.design-surface-content { position: absolute; left: 0; top: 0; transform-origin: 0 0; }
.design-surface-error { color: #b03a2e; font: 12px sans-serif; }
</style>
