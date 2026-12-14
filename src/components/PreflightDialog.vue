<script setup>
import { ref, shallowRef, computed, onMounted, onUnmounted, watch } from 'vue'
import { registerBuiltinFonts } from '../lib/builtin-fonts.js'
import WorkflowDialog from './WorkflowDialog.vue'
import { createReview, reviewCsv } from '../lib/batch-review.cjs'
import { toUserMessage } from '../../electron/user-error.cjs'
const props = defineProps({ ds: Object, payload: Object })
const emit = defineEmits(['close', 'scope', 'preview', 'edit'])
const results = ref(), completed = ref(0), review = shallowRef(), error = ref(''), uniqueKey = ref(''), filter = ref(''), page = ref(0)
const indexes = props.payload.rows || props.ds.rows.map((_, i) => i)
const added = [], names = new Map()
let scan, disposed = false
const ctx = document.createElement('canvas').getContext('2d')
function face(field) {
  const family = names.get(field.fontFamily) || field.fontFamily
  return (field.bold ? 'bold ' : '') + '100px ' + (family ? JSON.stringify(family) : 'serif')
}
function measure(line, size, f) {
  ctx.font = face(f)
  return ctx.measureText(line).width * size / 100
}
function inspect() {
  review.value = scan.result(uniqueKey.value)
  page.value = 0
  filter.value = ''
}
onMounted(async () => {
  try {
    const api = window.printpress
    const [tpl, fonts, checked, current] = await Promise.all([api.getTemplate(props.payload.templateId), api.listFonts(), api.printPhotoPreflight(props.payload), api.getDataset(props.ds.id)])
    if (disposed) return
    if (JSON.stringify([current.recordIds, current.rows, current.columns]) !== JSON.stringify([props.ds.recordIds, props.ds.rows, props.ds.columns])) throw Error('名单已变化，请刷新后再预检')
    registerBuiltinFonts(fonts.builtin)
    for (const font of fonts.uploaded) {
      if (!font.cssFamily || !tpl.fields.some(f => f.fontFamily === font.family)) continue
      names.set(font.family, font.cssFamily)
      const ff = new FontFace(font.cssFamily, 'url("pp://media/print-fonts/' + encodeURIComponent(font.file) + '")')
      document.fonts.add(ff)
      added.push(ff)
    }
    await Promise.all([...new Set(tpl.fields.map(face))].map(font => document.fonts.load(font, '姓名Ab')))
    if (disposed) return
    // Work on the validated plain snapshot. Yield between short slices so a
    // large list cannot hold the dialog open after the user closes it.
    scan = createReview(current, tpl, indexes, checked, measure)
    while (!disposed && completed.value < indexes.length) {
      const start = performance.now()
      do { completed.value = scan.advance(16) }
      while (completed.value < indexes.length && performance.now() - start < 10)
      if (completed.value < indexes.length) await new Promise(resolve => setTimeout(resolve, 0))
    }
    if (!disposed) inspect()
  } catch (err) { error.value = toUserMessage(err) }
})
onUnmounted(() => { disposed = true; for (const ff of added) document.fonts.delete(ff) })
const kinds = computed(() => [...new Set(review.value.problems.map(p => p.kind))])
const filtered = computed(() => review.value.problems.filter(p => !filter.value || p.kind === filter.value))
watch(filter, () => { page.value = 0 })
watch([filter, page, review], () => results.value?.scrollTo(0, 0), { flush:'post' })
function download() {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([reviewCsv(review.value.problems)], { type: 'text/csv;charset=utf-8' }))
  a.download = '出片预检.csv'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 5000)
}
</script>
<template>
  <WorkflowDialog title="出片预检" icon="check" :width="780" @close="emit('close')">
    <p v-if="error" role="alert">{{ error }}</p>
    <div v-else-if="!review" role="status">
      {{ completed ? '正在核对文字排版' : '正在核对名单、照片和字体…' }}
      <span v-if="completed">{{ completed }} / {{ indexes.length }} 行</span>
      <progress aria-label="出片预检进度" :value="completed || undefined" :max="indexes.length || 1" />
    </div>
    <template v-else>
      <section>
        <div class="review-counts" aria-live="polite">检查 {{ indexes.length }} 行 · <b>{{ indexes.length - review.clean.length }} 行需核对</b> · {{ review.problems.length }} 项提示</div>
        <select v-model="uniqueKey" aria-label="重复检查" @change="inspect">
          <option value="">整行查重</option>
          <option v-for="c in ds.columns" :key="c.key" :value="c.key">按 {{ c.label || c.key }} 查重</option>
        </select>
      </section>
      <p>排版按当前字体测宽和行高估算。建议抽看首尾、中间和各字段最长的记录。</p>
      <nav>抽看 <button v-for="i in review.samples" :key="i" class="btn btn-mini" @click="emit('preview', indexes.indexOf(i))">第 {{ i + 1 }} 行</button></nav>
      <template v-if="review.problems.length">
        <section><select v-model="filter" aria-label="筛选问题"><option value="">全部问题</option><option v-for="k in kinds" :key="k">{{ k }}</option></select>
          <button class="btn btn-mini" @click="download">导出全部问题 CSV</button></section>
        <article ref="results">
          <div v-for="(p, i) in filtered.slice(page*50, page*50+50)" :key="i">
            <span>{{ p.row + 1 }} 行</span><b>{{ p.kind }}</b><span>{{ p.key }}　{{ p.message }}</span>
            <button class="btn btn-mini" @click="emit('preview', indexes.indexOf(p.row))">预览</button>
            <button v-if="p.key && p.kind !== '绑定'" class="btn btn-mini" @click="emit('edit', p)">去数据页</button>
          </div>
        </article>
        <section v-if="filtered.length > 50"><button class="btn btn-mini" :disabled="page === 0" @click="page--">上一页</button>
          {{ page + 1 }} / {{ Math.ceil(filtered.length / 50) }}
          <button class="btn btn-mini" :disabled="(page+1)*50 >= filtered.length" @click="page++">下一页</button></section>
        <footer><span>{{ review.clean.length ? '仅调整勾选范围，名单保持不变' : '每行都有提示，请检查名单或更换查重字段。' }}</span>
          <button class="btn-primary" v-if="review.clean.length" @click="emit('scope', review.clean)">仅选无提示的 {{ review.clean.length }} 行</button></footer>
      </template>
      <p class="clear" v-else role="status">本次检查未发现问题。</p>
    </template>
  </WorkflowDialog>
</template>
<style scoped>
section, nav, article>div { display:flex; align-items:center; gap:10px; justify-content:space-between }
section, nav { flex-wrap:wrap }
section:not(:first-child), nav { margin-top:16px }
nav { justify-content:flex-start }
footer span { margin-right:auto; color:var(--ink-2) }
.review-counts { font-size:14px; font-variant-numeric:tabular-nums }
article { max-height:36vh; overflow:auto; margin-top:10px; background:var(--paper); padding:0 12px; border-radius:10px }
article>div { border-bottom:1px solid var(--line); padding:9px 0 }
article>div:last-child { border-bottom:0 }
article span:nth-child(3) { flex:1; overflow-wrap:anywhere }
b { color:var(--accent-ink) }
.clear { padding:12px 14px; border-radius:8px; background:var(--ok-soft); border-left:3px solid var(--ok) }
</style>
