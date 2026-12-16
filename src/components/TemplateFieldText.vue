<script setup>
import { computed } from 'vue'
import { qrSvg } from '../../electron/variable-fields.cjs'
import { fieldDirection, graphemes } from '../../electron/field-text.cjs'
const props = defineProps({ field: { type: Object, required: true }, text: { type: String, default: '' } })
const direction = computed(() => fieldDirection(props.field))
const chars = computed(() => graphemes(props.text))
const qr = computed(() => {
  try { return props.text && 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(qrSvg(props.field, props.text)) }
  catch { return '' }
})
</script>

<template>
  <template v-if="field.kind === 'qr'">
    <img v-if="qr" class="qr-code" :src="qr" alt="二维码" draggable="false">
    <span v-else class="qr-error">{{ text ? '内容过长' : '空值留白' }}</span>
  </template>
  <span v-else-if="direction === 'horizontal'">{{ text }}</span>
  <span v-else class="field-vertical"><span v-for="(char, index) in chars" :key="index" class="field-glyph"><span :class="direction">{{ char }}</span></span></span>
</template>

<style scoped>
.qr-code, .qr-error { width: 100%; height: 100%; display: block; pointer-events: none; }
.qr-error { font-size: 11px; white-space: normal; }
.field-vertical { display: inline-flex; flex-direction: column; vertical-align: top; }
.field-glyph { display: flex; align-items: center; justify-content: center; width: 1em; height: 1em; line-height: 1; }
.field-glyph > span { display: block; }
.field-glyph > .vertical-left { transform: rotate(-90deg); }
.field-glyph > .vertical-right { transform: rotate(90deg); }
</style>
