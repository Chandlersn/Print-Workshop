<script setup>
import { computed, ref, watch } from 'vue'

// Keep the entire report available to actions, only mounting one page of controls.
const props = defineProps({ items: { type: Array, required: true }, size: { type: Number, default: 50 } })
const page = ref(1)
const count = computed(() => Math.max(1, Math.ceil(props.items.length / props.size)))
const visible = computed(() => props.items.slice((page.value - 1) * props.size, page.value * props.size))
watch(() => props.items, () => { page.value = 1 })
watch(count, n => { page.value = Math.min(page.value, n) })
function jump(event) {
  const n = Number(event.target.value)
  if (Number.isInteger(n) && n >= 1 && n <= count.value) page.value = n
  event.target.value = String(page.value)
}
</script>

<template>
  <div v-if="count > 1" class="list-pager">
    <button type="button" class="btn btn-mini" :disabled="page === 1" @click="page--">上一页</button>
    <label>第 <input aria-label="跳转页码" inputmode="numeric" :value="page" @change="jump" @keydown.enter.prevent="jump"> / {{ count }} 页</label>
    <button type="button" class="btn btn-mini" :disabled="page === count" @click="page++">下一页</button>
  </div>
  <slot :items="visible" :page="page" />
</template>

<style scoped>
.list-pager { display:flex; align-items:center; justify-content:center; gap:8px; padding:6px 0; font-size:12px; flex-wrap:wrap }
.list-pager input { width:5em; text-align:center; color:inherit; background:var(--paper); border:1px solid var(--line); border-radius:4px }
</style>
