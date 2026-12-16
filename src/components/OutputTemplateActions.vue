<script setup>
import AppIcon from './AppIcon.vue'
defineProps({ duplex: Boolean, pending: Boolean, disabled: Boolean })
const emit = defineEmits(['create'])
</script>

<template>
  <p v-if="pending" class="pending">已有未完成的模板。关闭窗口，点「继续编辑」可回到草稿。</p>
  <div v-else class="create">
    <button :disabled="disabled" data-testid="new-output-template" @click="emit('create', 'new')">
      <AppIcon name="add" :size="15" />{{ duplex ? '新建背面' : '新建模板' }}
    </button>
    <button :disabled="disabled" data-testid="copy-output-template" @click="emit('create', 'copy')">
      <AppIcon name="copy" :size="15" />{{ duplex ? '复制正面再编辑' : '复制当前模板' }}
    </button>
    <button v-if="duplex" :disabled="disabled" data-testid="fixed-back" @click="emit('create', 'image')">
      <AppIcon name="image" :size="15" />上传固定背面图
    </button>
  </div>
</template>

<style scoped>
.create { display: flex; flex-wrap: wrap; gap: 6px; }
button { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; padding: 7px 9px; color: var(--accent-ink); }
.pending { font-size: 12px; color: var(--ink-2); }
</style>
