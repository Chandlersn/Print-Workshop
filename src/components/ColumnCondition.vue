<script setup>
import { operators } from '../../electron/variable-fields.cjs'
defineProps({ modelValue: Object, columns: Array, label: String, placeholder: String, defaultOp: String })
const emit = defineEmits(['update:modelValue', 'edit'])
</script>
<template>
  <div class="condition" @focusin="emit('edit')">
    <label>{{ label }}
      <select data-testid="condition-column" :value="modelValue?.column || ''"
        @change="emit('update:modelValue', $event.target.value ? { column: $event.target.value, op: defaultOp || 'filled', value: '' } : null)">
        <option value="">{{ placeholder || '不限' }}</option>
        <option v-for="c in columns" :key="c.key" :value="c.key">{{ c.alias || c.key }}</option>
      </select>
    </label>
    <template v-if="modelValue">
      <select aria-label="判断方式" data-testid="condition-op" :value="modelValue.op" @change="emit('update:modelValue', { ...modelValue, op: $event.target.value })">
        <option v-for="(name,key) in operators" :key="key" :value="key">{{ name }}</option>
      </select>
      <input v-if="!['empty','filled'].includes(modelValue.op)" aria-label="条件值" placeholder="请输入条件值" data-testid="condition-value" :value="modelValue.value"
        @input="emit('update:modelValue', { ...modelValue, value: $event.target.value })">
    </template>
  </div>
</template>
<style scoped>
.condition, label { display:flex; align-items:center; flex-wrap:wrap; gap:6px; font-size:12px; }
input,select { min-width:0; max-width:130px; border:1px solid var(--line-strong); border-radius:5px; color:var(--ink); background:var(--input-bg); padding:5px; font:inherit; }
</style>
