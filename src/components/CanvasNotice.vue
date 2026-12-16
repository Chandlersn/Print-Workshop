<script setup>
defineProps({ error: String, message: String })
defineEmits(['close'])
</script>

<template>
  <div v-if="error || message" class="notice canvas-feedback" :class="error ? 'error' : 'success'" :role="error ? 'alert' : 'status'">
    <span>{{ error || message }}</span>
    <button type="button" class="notice-close" @click="$emit('close')">关闭</button>
  </div>
</template>

<style scoped>
/* 提示的出现和消失不能挪动正在操作的控件。除关闭按钮外，鼠标仍能操作画布。 */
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
.notice-close {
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
