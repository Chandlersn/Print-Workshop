<script setup>
import { ref, watch } from 'vue'

// A partially typed number belongs to the input. A notice or a canvas redraw
// must not replace it with the last committed value while the user is typing.
const props = defineProps({
  value: Number, min: Number, max: Number, step: { type: Number, default: 1 },
})
const emit = defineEmits(['resize', 'finish', 'invalid'])
const draft = ref(null)
watch(() => props.value, value => {
  if (Number(draft.value) !== value) draft.value = null
})
function valid(n) {
  return Number.isFinite(n) && n >= props.min && n <= props.max && (props.step !== 1 || Number.isInteger(n))
}
function input(event) {
  draft.value = event.target.value
  const n = event.target.valueAsNumber
  if (valid(n) && n !== props.value) emit('resize', n)
}
function commit(event) {
  const n = event.target.valueAsNumber
  draft.value = null
  if (valid(n)) {
    if (n !== props.value) emit('resize', n)
  } else if (props.step === 1 && Number.isFinite(n) && n > 0) {
    const clamped = Math.min(props.max, Math.max(props.min, Math.round(n)))
    event.target.value = String(clamped)
    if (clamped !== props.value) emit('resize', clamped)
  } else {
    event.target.value = String(props.value)
    if (Number.isFinite(n)) emit('invalid')
  }
}
function finish(event) {
  if (draft.value !== null) commit(event)
  emit('finish')
}
</script>

<template>
  <input type="number" :min="min" :max="max" :step="step" :value="draft ?? value"
    @input="input" @change="commit" @blur="finish" @keydown.enter.prevent="finish">
</template>
