<script setup>
import { printGuides as settings, printInsets } from '../lib/print-guides.js'
defineProps({ size: Object })
</script>

<template>
  <div class="print-guides">
    <label class="switch"><input type="checkbox" v-model="settings.enabled" data-testid="print-guides-enable"> 安全区与出血线</label>
    <template v-if="settings.enabled">
      <div class="dimensions">
        <label>安全区 mm<input v-model.number="settings.safe" data-testid="print-guides-safe" type="number" min="0" step="0.5"></label>
        <label>出血 mm<input v-model.number="settings.bleed" data-testid="print-guides-bleed" type="number" min="0" step="0.5"></label>
        <label>页边距 mm<input v-model.number="settings.margin" data-testid="print-guides-margin" type="number" min="0" step="0.5"></label>
        <label>装订加宽 mm<input v-model.number="settings.binding" data-testid="print-guides-binding" type="number" min="0" step="0.5"></label>
        <label v-if="settings.binding">装订侧
          <select v-model="settings.side" data-testid="print-guides-side">
            <option value="left">左</option><option value="right">右</option><option value="top">上</option><option value="bottom">下</option>
          </select>
        </label>
      </div>
      <p v-if="!printInsets(size)" role="alert">请检查尺寸，留白不能占满成品，出血不能超过短边的一半。</p>
      <p v-else>绿线为安全区，红线为出血，灰线为页边距。仅辅助定位，不扩大出片尺寸。</p>
    </template>
  </div>
</template>

<style scoped>
.print-guides { font-size: 12px; color: var(--ink-2); }
.switch { display: flex; align-items: center; gap: 4px; cursor: pointer; }
.dimensions { margin-top: 8px; display: grid; grid-template-columns: repeat(auto-fit, minmax(104px, 1fr)); gap: 8px; }
.dimensions label { display: grid; gap: 4px; font-size: 11px; }
input:not([type=checkbox]), select { font: inherit; color: var(--ink); min-width: 0; background: var(--input-bg); border: 1px solid var(--line-strong); padding: 6px; border-radius: 5px; }
p { margin: 6px 0 0; line-height: 1.6; font-size: 11px; }
p[role=alert] { color: var(--warn); }
</style>
