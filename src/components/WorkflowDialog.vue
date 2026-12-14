<script setup>
import { ref, onMounted, onBeforeUnmount } from 'vue'
import AppIcon from './AppIcon.vue'

const props = defineProps({
  title: { type: String, required: true },
  icon: { type: String, required: true },
  width: { type: Number, default: 600 },
  locked: Boolean,
  manual: Boolean,
})
const emit = defineEmits(['close'])
const panel = ref()
function showModal() {
  if (!panel.value.open) panel.value.showModal()
}
function close() {
  if (panel.value?.open) panel.value.close()
}
function requestClose() {
  if (!props.locked) emit('close')
}
defineExpose({ showModal, close, get open() { return !!panel.value?.open } })
onMounted(() => { if (!props.manual) showModal() })
onBeforeUnmount(close)
</script>

<template>
  <dialog ref="panel" class="workflow" :aria-label="title" :style="{ '--panel-width': width + 'px' }"
    @cancel.prevent="requestClose" @keydown.stop>
    <header class="workflow-title">
      <span><AppIcon :name="icon" :size="20" /></span>
      <h2>{{ title }}</h2>
      <button type="button" class="btn-ghost" :disabled="locked" @click="requestClose">关闭</button>
    </header>
    <div class="workflow-body"><slot /></div>
  </dialog>
</template>

<style scoped>
.workflow {
  width:min(var(--panel-width), 94vw);
  max-height:90vh;
  padding:0;
  overflow:hidden;
  color:var(--ink);
  background:var(--paper-card);
  border:1px solid var(--line-strong);
  border-radius:16px;
  box-shadow:0 20px 72px #100d0a38;
  font-size:13px;
}
.workflow[open] { display:flex; flex-direction:column }
.workflow::backdrop { background:#10131c80 }
.workflow-title {
  flex:none; display:flex; align-items:center; gap:12px;
  padding:16px 22px; border-bottom:1px solid var(--line);
}
.workflow-title span {
  display:grid; place-items:center; height:34px; width:34px; flex:none;
  border-radius:10px; color:var(--accent-ink); background:var(--cinnabar-soft);
}
.workflow-title h2 { margin:0; font-size:17px; line-height:1.4; flex:1; overflow-wrap:anywhere }
.workflow-body { min-height:0; padding:18px 22px 22px; overflow:auto; overscroll-behavior:contain }
.workflow-body :deep(p) { line-height:1.65; color:var(--ink-2); overflow-wrap:anywhere }
.workflow-body :deep(p:first-child) { margin-top:0 }
.workflow-body :deep(p:last-child) { margin-bottom:0 }
.workflow-body :deep(.btn-mini) { padding:5px 10px; font-size:12px }
.workflow-body :deep(button) { white-space:nowrap }
.workflow-body :deep(select), .workflow-body :deep(input[type=number]) {
  border:1px solid var(--line-strong); border-radius:7px;
  background:var(--input-bg); color:var(--ink); padding:7px 10px; font:inherit; max-width:100%;
}
.workflow-body :deep(input) { accent-color:var(--cinnabar) }
.workflow-body :deep(footer) { display:flex; align-items:center; justify-content:flex-end; flex-wrap:wrap; gap:10px; margin-top:18px }
.workflow-body :deep(p[role=alert]) {
  color:var(--danger); background:var(--danger-soft); border-radius:8px; padding:12px;
}
.workflow-body :deep(select) { padding-right:26px }
.workflow-body :deep(progress) {
  display:block; width:100%; height:7px; border:0; margin-top:12px; accent-color:var(--accent-solid);
}
@media (max-height: 650px) {
  .workflow-title { padding:10px 18px }
  .workflow-body { padding:14px 18px }
}
</style>
