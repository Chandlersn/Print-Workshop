<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import PhotoSingleEditor from './PhotoSingleEditor.vue'
import PhotoCutoutSummary from './PhotoCutoutSummary.vue'
import { smartModel } from '../../electron/photo-models.cjs'
import { photoBackgrounds, photoProcessingRevision } from '../lib/photo-processing.js'
import { toUserMessage } from '../../electron/user-error.cjs'
import FeedbackNotice from './FeedbackNotice.vue'
import { gotoCell } from '../lib/cell-nav.js'
const props = defineProps({ datasetId: { type: String, required: true }, column: { type: String, default: '' }, report: Object, refreshKey: { type: Number, default: 0 } })
const emit = defineEmits(['applied'])
const opened = ref(false), loading = ref(false), error = ref(''), rows = ref([]), counts = ref(null), templates = ref([]), templateId = ref('')
const mode = ref('processed'), filter = ref('all'), search = ref(''), page = ref(0), previews = ref({}), editing = ref(null)
const previewColor = ref('')
let alive = true, generation = 0, previewGeneration = 0
const smartFilters = [
  { id: 'smart', label: '智能抠图', match: result => !!result },
  { id: 'retried', label: '已重试', match: result => result?.initial.length > 0 },
  { id: 'switched', label: '改用标准模型', match: result => result?.model === smartModel.steps[1] },
  { id: 'check', label: '建议复核抠图', match: result => result?.remaining.length > 0 }
]
const smartCounts = computed(() => {
  const source = opened.value && counts.value ? rows.value : props.report?.results || []
  return smartFilters.map(group => ({ ...group, count: source.filter(row => group.match(row.processing?.analysis?.smart)).length }))
})
function showGroup(id) {
  filter.value = opened.value && filter.value === id ? 'all' : id
  search.value = ''; page.value = 0; opened.value = true
}
const filtered = computed(() => {
  const group = smartFilters.find(item => item.id === filter.value)
  const query = search.value.trim().toLocaleLowerCase()
  return rows.value.filter(row => {
    if (query && !`${row.label} ${row.name} ${row.rowIndex + 1}`.toLocaleLowerCase().includes(query)) return false
    if (group) return group.match(row.processing?.analysis?.smart)
    if (filter.value === 'issues') return row.issues.length > 0
    if (filter.value === 'single') return row.individual
    if (filter.value === 'pending') return !!row.processingError
    return true
  })
})
const pageCount = computed(() => Math.max(1, Math.ceil(filtered.value.length / 24)))
const displayed = computed(() => filtered.value.slice(page.value * 24, (page.value + 1) * 24))
watch([filter, search], () => { page.value = 0 })
watch(pageCount, count => { page.value = Math.min(page.value, count - 1) })
async function refresh() {
  if (!opened.value) return
  const token = ++generation
  loading.value = true; error.value = ''
  try {
    const [review, available] = await Promise.all([window.printpress.reviewPhotoProcessing({ datasetId: props.datasetId, ...(templateId.value ? { templateId: templateId.value } : {}) }), window.printpress.listTemplates()])
    if (!alive || token !== generation) return
    rows.value = review.rows; counts.value = review.counts; templates.value = available.filter(item => item.datasetId === props.datasetId)
    await loadPreviews()
  } catch (err) { if (alive && token === generation) error.value = toUserMessage(err) }
  finally { if (alive && token === generation) loading.value = false }
}
async function loadPreviews() {
  const token = ++previewGeneration
  previews.value = {}
  if (!opened.value || mode.value !== 'template' || !templateId.value || !displayed.value.length) return
  try {
    const result = await window.printpress.reviewPhotoProcessing({ datasetId: props.datasetId, templateId: templateId.value, previewRows: displayed.value.map(row => row.rowIndex) })
    if (alive && token === previewGeneration) previews.value = Object.fromEntries(result.previews.map(item => [item.rowIndex, item]))
  } catch (err) { if (alive && token === previewGeneration) error.value = toUserMessage(err) }
}
watch(() => [opened.value, props.datasetId, props.refreshKey, templateId.value, photoProcessingRevision.value], refresh)
watch(() => [mode.value, page.value, filter.value, search.value], loadPreviews)
function applied() { emit('applied'); refresh() }
onBeforeUnmount(() => { alive = false; generation++; previewGeneration++ })
</script>

<template>
  <section class="photo-review" data-testid="photo-review-panel">
    <header><div><h2>批量效果检查</h2><p>集中查看处理结果、单张例外和输出问题，点击照片继续编辑。</p></div><button data-testid="photo-review-toggle" class="btn-ghost" @click="opened = !opened">{{ opened ? '收起检查' : '打开批量检查' }}</button></header>
    <div v-if="smartCounts[0].count" class="smart-counts" data-testid="smart-counts" role="group" aria-label="按智能抠图结果筛选人员">
      <button v-for="group in smartCounts" :key="group.id" :data-smart-group="group.id"
        :aria-pressed="opened && filter === group.id" :disabled="!group.count && filter !== group.id"
        @click="showGroup(group.id)">{{ group.label }} <b>{{ group.count }}</b> 人</button>
    </div>
    <template v-if="opened">
      <div class="review-controls">
        <label>显示<select v-model="mode" data-testid="photo-review-mode"><option value="original">原始照片</option><option value="processed">处理后</option><option value="template">套用底图与模板</option></select></label>
        <label v-if="mode === 'processed'" title="只改变查看效果，打印和导出仍保留透明背景">预览底色
          <select v-model="previewColor" data-testid="photo-review-background">
            <option v-for="bg in photoBackgrounds" :key="bg.id" :value="bg.color">{{ bg.name }}</option>
          </select>
        </label>
        <label>检查模板<select v-model="templateId" data-testid="photo-review-template"><option value="">未选择模板</option><option v-for="item in templates" :key="item.id" :value="item.id">{{ item.name }}</option></select></label>
        <label>筛选<select v-model="filter" data-testid="photo-review-filter">
          <option value="all">全部记录</option><option value="issues">有检查提示</option><option value="pending">待处理照片</option><option value="single">已单独修改</option>
          <optgroup v-if="smartCounts[0].count || smartFilters.some(item => item.id === filter)" label="智能抠图">
            <option v-for="group in smartCounts" :key="group.id" :value="group.id">{{ group.label }}</option>
          </optgroup>
        </select></label>
        <label>查找<input v-model="search" data-testid="photo-review-search" placeholder="姓名、照片名或行号"></label>
        <button class="btn-ghost" :disabled="loading" @click="refresh">刷新检查</button>
      </div>
      <p v-if="counts" class="review-counts">共 {{ counts.total }} 人 · {{ counts.problems }} 人有提示 · {{ counts.blocking }} 人需处理后输出 · {{ counts.individual }} 人已单独修改</p>
      <p v-if="loading" role="status">正在检查照片…</p>
      <p v-else-if="!filtered.length && rows.length" class="review-counts">没有符合条件的记录。<button class="btn-ghost" @click="showGroup('all')">查看全部</button></p>
      <Teleport to="#photo-feedback">
        <FeedbackNotice stacked class="review-error" :error="error" @close="error = ''" />
      </Teleport>
      <p v-if="mode === 'template' && !templateId">选择一个模板，预览会使用与打印相同的排版和变量照片。</p>
      <div class="review-grid">
        <article v-for="row in displayed" :key="row.rowId" :data-review-row="row.rowIndex" :class="{ flagged: row.issues.length, problematic: row.issues.some(issue => issue.blocking) }">
          <button class="review-image" :style="mode === 'processed' && previewColor && row.status === 'matched' ? { background: previewColor } : null"
            :disabled="row.status !== 'matched'" :aria-label="`编辑第 ${row.rowIndex + 1} 行照片`" @click="editing = row">
            <template v-if="mode === 'template' && templateId"><iframe v-if="previews[row.rowIndex]?.html" :srcdoc="previews[row.rowIndex].html" :style="{ height: `${previews[row.rowIndex].height}px` }" sandbox="allow-same-origin" tabindex="-1" title="此人的实际模板效果"></iframe><span v-else>{{ previews[row.rowIndex]?.error ? toUserMessage(previews[row.rowIndex].error) : '正在生成模板预览…' }}</span></template>
            <img v-else-if="row.assetId && row.status === 'matched'" :src="`pp://media/${mode === 'original' ? row.assetId : row.processedAssetId || row.assetId}`" loading="lazy" :alt="row.label">
            <span v-else>暂无可用照片</span>
          </button>
          <strong>第 {{ row.rowIndex + 1 }} 行 · {{ row.label }}</strong><small>{{ row.name }} <span v-if="row.individual">· 单张修改</span></small>
          <PhotoCutoutSummary v-if="row.processing?.model" compact :model="row.processing.model" :decision="row.processing.analysis?.smart" :edited="row.processing.edited" />
          <p v-for="issue in row.issues" :key="issue.code" class="review-issue" :class="{ blocking: issue.blocking }">{{ issue.message }}</p>
          <div class="review-row-actions"><button :disabled="row.status !== 'matched'" @click="editing = row">单张编辑</button><button @click="gotoCell(datasetId, row.rowIndex, column)">定位记录</button></div>
        </article>
      </div>
      <footer><span>{{ filtered.length }} 条 · 第 {{ page + 1 }} / {{ pageCount }} 页</span><button :disabled="page <= 0" @click="page--">上一页</button><button :disabled="page >= pageCount - 1" @click="page++">下一页</button></footer>
    </template>
    <PhotoSingleEditor v-if="editing" :dataset-id="datasetId" :row="editing" @close="editing = null" @applied="applied" />
  </section>
</template>

<style scoped>
.review-grid article.flagged:not(.problematic) { border-color:var(--warn-line); box-shadow:inset 0 0 0 1px var(--warn-line); }
.smart-counts { display:flex; gap:8px; flex-wrap:wrap; margin-top:12px; }
.smart-counts button { padding:7px 12px; font-size:12px; font-variant-numeric:tabular-nums; }
.smart-counts b { font-size:14px; margin-left:4px; }
.smart-counts button[aria-pressed="true"] { background:var(--cinnabar-soft); border-color:var(--accent-ink); color:var(--accent-ink); }
.smart-counts button[data-smart-group="check"]:enabled:not([aria-pressed="true"]) { background:var(--warn-soft); color:var(--warn); border-color:var(--warn-line); }
.photo-review{margin:18px 0;padding:20px;border:1px solid var(--line);border-radius:12px;background:var(--paper-card)}header,.review-controls,footer,.review-row-actions{display:flex;align-items:center;gap:12px;flex-wrap:wrap}header{justify-content:space-between}h2{margin:0;font-size:16px}header p,.review-counts{color:var(--stone);font-size:12px}.review-controls{margin:16px 0;align-items:end}.review-controls label{display:grid;gap:5px;font-size:12px}.review-controls input,.review-controls select{padding:7px;border:1px solid var(--line);border-radius:5px;background:var(--paper-card);color:var(--ink)}.review-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:14px}.review-grid article{min-width:0;border:1px solid var(--line);border-radius:8px;padding:10px;display:flex;flex-direction:column;gap:7px}.review-grid article.problematic{border:3px solid var(--danger)}.review-image{width:100%;min-height:180px;height:250px;display:flex;justify-content:center;align-items:center;overflow:auto;border:0;background:repeating-conic-gradient(#eee 0% 25%,#fff 0% 50%) 0 0/16px 16px;cursor:pointer}.review-image img{max-width:100%;max-height:100%;object-fit:contain}.review-image iframe{width:240px;min-width:240px;flex-shrink:0;border:0;pointer-events:none;align-self:flex-start}.review-grid small{color:var(--stone)}.review-issue{margin:0;font-size:12px;color:var(--warn)}.review-issue.blocking,.review-error{color:var(--danger)}.review-row-actions{margin-top:auto}.review-row-actions button,footer button{font-size:12px}footer{margin-top:16px}.single-mask{position:fixed;inset:0;z-index:2000;display:grid;place-items:center;background:#17130f88}.single-dialog{width:min(1080px,calc(100vw - 32px));max-height:calc(100vh - 32px);overflow:auto;background:var(--paper-card);border-radius:12px;padding:16px}.single-dialog header{padding:8px}
</style>
