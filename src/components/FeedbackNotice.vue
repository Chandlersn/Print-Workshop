<script setup>
import { computed, ref, watch } from 'vue'

const props = defineProps({ error: String, message: String, neutral: Boolean, stacked: Boolean })
defineEmits(['close'])
const text = computed(() => props.error || props.message || '')
const long = computed(() => text.value.length > 64 || /[\r\n]/.test(text.value))
const expanded = ref(false)
watch(text, () => { expanded.value = false })
</script>

<template>
  <div v-if="text" class="notice feedback-notice" :class="[error ? 'error' : neutral ? 'neutral' : 'success', { expanded, stacked, long }]" :role="error ? 'alert' : 'status'">
    <span class="notice-text">{{ text }}</span>
    <button v-if="long" type="button" :aria-expanded="expanded" @pointerdown.prevent @click="expanded = !expanded">{{ expanded ? '收起' : '展开' }}</button>
    <button type="button" class="notice-close" aria-label="关闭提示" @pointerdown.prevent @click="$emit('close')">关闭</button>
  </div>
</template>

<style scoped>
/* 默认让点击和滚轮穿过正文。只在用户主动展开长消息后允许滚动和复制。 */
.notice {
  position: fixed;
  z-index: 60;
  bottom: 16px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 12px;
  width: max-content;
  max-width: min(680px, 85vw);
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 6px;
  font-size: 12px;
  overflow-wrap: anywhere;
  pointer-events: none;
  box-shadow: 0 3px 12px #0002;
}
.notice.success { background: var(--ok-soft); color: var(--ok); }
.notice.error { background: var(--danger-soft); color: var(--danger); border-color: var(--danger); }
.notice.neutral { background: var(--ink); color: var(--paper); }
.notice.stacked { position: static; transform: none; }
.notice-text { min-width: 0; }
.long:not(.expanded) .notice-text {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.expanded .notice-text {
  white-space: pre-wrap;
  max-height: 32vh;
  overflow: auto;
  pointer-events: auto;
  user-select: text;
}
.notice button {
  pointer-events: auto;
  flex-shrink: 0;
  padding: 4px 10px;
  border: 1px solid currentColor;
  border-radius: 5px;
  background: transparent;
  color: inherit;
  font-size: 12px;
  cursor: pointer;
}
</style>
