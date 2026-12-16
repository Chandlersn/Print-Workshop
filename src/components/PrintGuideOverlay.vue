<script setup>
defineProps({ inset: { type: Object, required: true }, scale: { type: Number, required: true } })
</script>

<template>
  <div class="print-lines" aria-hidden="true">
    <i v-if="inset.margin" class="margin" :style="{ inset: inset.margin * scale + 'px' }"></i>
    <i v-if="inset.bleed" class="bleed" :style="{ inset: -inset.bleed * scale + 'px' }"></i>
    <i class="safe" :style="{ inset: [inset.top, inset.right, inset.bottom, inset.left].map(n => n * scale + 'px').join(' ') }"></i>
  </div>
</template>

<style scoped>
.print-lines { position: absolute; pointer-events: none; inset: 0; z-index: 8; }
i { position: absolute; display: block; box-sizing: border-box; }
.margin { border: 1px dotted #656565; }
.bleed { border: 1px dashed #db4242; }
.safe { border: 1px dashed #008867; }
</style>
