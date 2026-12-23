<script setup>
import { computed } from 'vue'
import { models, smartModel } from '../../electron/photo-models.cjs'
import { reasons } from '../../electron/photo-smart-cutout.cjs'

const props = defineProps({ decision: Object, model: String, compact: Boolean, edited: Boolean })
const name = computed(() => models.find(item => item.id === (props.decision?.model || props.model))?.name)
const retried = computed(() => Boolean(props.decision?.initial.length))
const switched = computed(() => props.decision?.model === smartModel.steps[1])
const remaining = computed(() => props.decision?.remaining || [])
const reasonText = codes => codes.map(code => reasons[code]).filter(Boolean).join('、')
</script>

<template>
  <div v-if="name" class="cutout-summary" :class="{ compact }" data-testid="photo-cutout-summary">
    <div class="result">
      <b v-if="decision" :class="{ attention: remaining.length }">{{ remaining.length ? '建议复核抠图' : retried ? '已重试' : '抠图首轮通过' }}</b>
      <strong>{{ retried ? (switched ? '改用' : '保留') : '采用' }} {{ name }}</strong>
      <span v-if="edited">· 已手工修补</span>
    </div>
    <p v-if="retried && (!compact || switched)">{{ reasonText(decision.initial) }}。已用 PP-Matting 重试。</p>
    <p v-if="!compact && remaining.length" class="hint">{{ edited ? '修补前' : '重试后' }}仍有提示，请检查抠图效果。{{ reasonText(remaining.filter(code => !decision.initial.includes(code))) }}</p>
  </div>
</template>

<style scoped>
.cutout-summary { margin:8px 0; padding:10px 12px; background:var(--paper); border-radius:7px; color:var(--ink-2); font-size:12px; line-height:1.6; }
.compact { margin:0; padding:0; background:transparent; }
.result { display:flex; align-items:center; gap:7px; flex-wrap:wrap; }
b { color:var(--accent-ink); background:var(--cinnabar-soft); padding:1px 6px; border-radius:4px; font-weight:500; }
b.attention { color:var(--warn); background:var(--warn-soft); }
p { margin:4px 0 0; color:var(--stone); }
.hint { color:var(--warn); }
</style>
