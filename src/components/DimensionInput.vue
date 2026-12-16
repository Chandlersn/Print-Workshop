<script setup>
import { ref, watch } from 'vue'

// A partially typed number belongs to the input. A notice or a canvas redraw
// must not replace it with the last committed value while the user is typing.
const props = defineProps({
  value: Number, min: Number, max: Number, step: { type: Number, default: 1 },
})
const emit = defineEmits(['resize', 'finish', 'invalid'])
const draft = ref(null)
// 同一轮输入内，父组件传回的 value 可能仍是旧值。用最后一次有效输入去重，
// 例如 297 → 300 → 297 必须把最后的 297 也交给画布。
let accepted = props.value
watch(() => props.value, value => {
  if (accepted !== value) draft.value = null
  accepted = value
})
function resize(n) {
  if (n === accepted) return
  accepted = n
  emit('resize', n)
}
function valid(n) {
  return Number.isFinite(n) && n >= props.min && n <= props.max && (props.step !== 1 || Number.isInteger(n))
}
function input(event) {
  draft.value = event.target.value
  const n = event.target.valueAsNumber
  if (valid(n)) resize(n)
}
function commit(event) {
  const n = event.target.valueAsNumber
  draft.value = null
  if (valid(n)) {
    resize(n)
  } else if (props.step === 1 && Number.isFinite(n) && n > 0) {
    const clamped = Math.min(props.max, Math.max(props.min, Math.round(n)))
    event.target.value = String(clamped)
    resize(clamped)
  } else {
    event.target.value = String(accepted)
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
