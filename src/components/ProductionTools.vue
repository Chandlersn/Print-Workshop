<script setup>
import { computed, ref, shallowRef, watch } from 'vue'
import { reviewOutput, hasOutput, paperLabel, fitPreview } from '../lib/review-output.js'
import OutputTemplateActions from './OutputTemplateActions.vue'
import PagedItems from './PagedItems.vue'
import { groupRows, duplexAxis } from '../../electron/output-plan.cjs'
import { toUserMessage } from '../../electron/user-error.cjs'

const props = defineProps({
  showExtra: { type:Boolean, default:true },
  dataset: Object, template: Object, templates: Array, rows: Array,
  offset: Object, disabled: Boolean, printDisabled: Boolean, dpi: [String, Number], pendingDraft: Boolean,
})
const emit = defineEmits(['output', 'select', 'create'])
const labels = { duplex: '双面打印', groups: '分组 PDF', smart: '智能补打' }
const modal = ref(null), active = ref(''), loading = ref(false), problem = ref('')
const column = ref(''), backId = ref(''), edge = ref('longEdge'), channel = ref('print')
const report = shallowRef(null), sheets = shallowRef([]), page = ref(0)
const frontReady = computed(() => ['grid','single'].includes(props.template.paper.kind))
const available = computed(() => props.templates.filter(t => t.id !== props.template.id &&
  t.datasetId === props.dataset.id && hasOutput(t)).map(t => {
    let issue = ''
    try { duplexAxis(props.template.paper, t.paper, edge.value) }
    catch (err) { issue = toUserMessage(err) }
    return { ...t, issue }
  }).sort((a,b) => Number(!!a.issue) - Number(!!b.issue)))
const compatible = computed(() => available.value.filter(t => !t.issue))
const back = computed(() => available.value.find(t => t.id === backId.value))
const selected = computed(() => props.rows ? props.rows.map(i => props.dataset.rows[i]) : props.dataset.rows)
const groups = computed(() => groupRows(selected.value, column.value).map(g => ({
  name: g.name, count: g.rows.length, pages: Math.ceil(g.rows.length / (report.value?.front?.photo.paper.perPage || 1)),
})))
const positions = computed(() => new Map(props.dataset.recordIds.map((key,i) => [key,i])))
function personLabel(id) {
  const row = props.dataset.rows[positions.value.get(id)]
  return props.dataset.columns.slice(0,2).map(c => row?.[c.key]).filter(Boolean).join(' ') || '空行'
}
const candidates = computed(() => {
  const data = report.value
  if (!data?.missing) return []
  return [
    ['missing','无成功记录',data.missing],
    ['changed',data.legacy || data.legacyFields ? '名单字段变更（含旧记录）' : '文字或二维码变更',data.reasons?.roster || data.changed],
    ['photo','照片或取景变更',data.reasons?.photo || []],
    ['layout','模板或底图变更',data.reasons?.layout || []],
    ...(data.dataOnly?.length ? [['data-only','仅资料变更',data.dataOnly]] : []),
    ['uncertain','已保存，需核实',data.uncertain],
  ].map(([key,label,ids]) => {
    const names = ids.slice(0,4).map(personLabel)
    return { key, label, ids, sample: names.join('、') + (ids.length > 4 ? '…' : '') }
  })
})
const pending = computed(() => {
  const data = report.value
  if (!data?.missing) return []
  const selectedIds = new Set([...data.missing, ...data.changed])
  return props.dataset.recordIds.filter(id => selectedIds.has(id))
})
function open(kind, job, createdId) {
  if (kind === 'duplex') {
    backId.value = createdId || job?.duplex?.backTemplateId || back.value?.id || ''
    edge.value = job?.duplex?.edge || edge.value
  }
  if (kind === 'groups') column.value = job?.groupBy || column.value || props.dataset.columns[0]?.key
  active.value = kind
  modal.value.showModal()
}
defineExpose({ open, close, isOpen: () => modal.value.open, showError: text => { problem.value = text } })
function close() {
  active.value = ''
  modal.value.close()
}
const payload = template => ({ datasetId: props.dataset.id, templateId: template.id,
  rows: props.rows ? [...props.rows] : null, outputDpi: props.dpi === 'original' ? 'original' : Number(props.dpi) })
let revision = 0
watch([active, backId, edge, channel, column, () => props.dataset, () => props.rows, () => props.templates], async () => {
  const seq = ++revision
  report.value = null
  sheets.value = []
  page.value = 0
  problem.value = ''
  if (!active.value) return
  loading.value = true
  try {
    if (active.value === 'smart') {
      const result = await window.printpress.historyScope({ smart: true, datasetId: props.dataset.id,
        templateId: props.template.id, mode: channel.value })
      if (seq === revision) report.value = result
      return
    }
    if (active.value === 'groups' && !props.dataset.columns.some(c => c.key === column.value)) throw Error('原分组列已删除，请重新选择。')
    const pair = active.value === 'duplex'
    if (pair && !frontReady.value) throw Error('请先选择单页或有效的多联模板作为正面。对折桌牌可直接单面打印。')
    if (pair && !backId.value) return
    if (pair && !back.value) throw Error('之前的背面模板已不可用，请重新选择或新建背面。')
    if (pair && back.value.issue) throw Error(back.value.issue)
    const [front, reverse] = await Promise.all([reviewOutput(props.template, payload(props.template)),
      pair ? reviewOutput(back.value, payload(back.value)) : null])
    if (seq !== revision) return
    const axis = pair ? duplexAxis(front.photo.paper, reverse.photo.paper, edge.value) : null
    report.value = { front, reverse, axis }
  } catch (err) {
    if (seq === revision) problem.value = toUserMessage(err)
  } finally { if (seq === revision) loading.value = false }
})

watch([report, page], async ([review, index], _, onCleanup) => {
  if (!review?.reverse) return
  let stale = false
  onCleanup(() => { stale = true })
  sheets.value = []
  problem.value = ''
  try {
    const pair = await Promise.all([props.template, back.value].map((t,i) =>
      window.printpress.printGenerate({ ...payload(t), previewOnly:true, previewPage:index, previewMirror:i ? review.axis : undefined })))
    if (!stale) sheets.value = pair.map(sheet => fitPreview(sheet, 250, 232))
  } catch (err) { if (!stale) problem.value = toUserMessage(err) }
})
function submit(action) {
  const { front, reverse } = report.value
  const params = reverse ? { duplex: { backTemplateId: backId.value, edge: edge.value,
    preflightFingerprint: reverse.photo.fingerprint } } : { groupBy: column.value }
  close()
  emit('output', action, front.photo.fingerprint, params)
}
function select(ids) {
  if (!ids.length) return
  close()
  emit('select', ids)
}
</script>

<template>
  <div class="tools">
    <button v-for="(name,key) in labels" :key="key" v-show="showExtra || key === 'smart'" :data-testid="'open-' + key" :disabled="disabled" @click="open(key)">{{ name }}</button>
    <dialog ref="modal" aria-labelledby="production-title" @cancel.prevent="close" @click.self="close">
      <section v-if="active">
        <header><h2 id="production-title">{{ labels[active] }}</h2><button @click="close" aria-label="关闭" data-testid="close-production">×</button></header>
        <p class="caption">{{ active === 'duplex' ? '正面 · ' : '' }}{{ template.name }} · {{ active === 'smart' ? '核对整份名单 ' + dataset.rows.length : '本次已选 ' + selected.length }} 人</p>
        <template v-if="active === 'duplex' && frontReady">
        <div class="row">
          <label>背面模板 <select v-model="backId" data-testid="back-template" :disabled="!compatible.length">
            <option value="" disabled>{{ compatible.length ? '请选择背面模板' : '暂无匹配的背面' }}</option>
            <option v-for="t in available" :key="t.id" :value="t.id" :disabled="!!t.issue">{{ t.name }}{{ t.issue ? '（纸张或版式不符）' : t.fixedOnly ? '（固定图）' : '' }}</option>
          </select></label>
          <label>翻页方式 <select v-model="edge" data-testid="duplex-edge">
            <option value="longEdge">长边翻页</option><option value="shortEdge">短边翻页</option>
          </select></label>
        </div>
        <div class="back-actions">
          <p v-if="!back || back.issue"><strong>{{ compatible.length ? '选择已有模板，或直接制作背面' : '先制作一份背面' }}</strong><br>
            自动沿用名单「{{ dataset.name }}」和正面版式（{{ paperLabel(template) }}）。所有人背面相同时，可直接上传 PNG 或 JPG。</p>
          <OutputTemplateActions duplex :disabled="disabled" :pending="pendingDraft" @create="emit('create', $event)" />
        </div>
        </template>
        <label v-if="active === 'groups'">按列分组 <select v-model="column" data-testid="group-column">
          <option v-for="c in dataset.columns" :key="c.key" :value="c.key">{{ c.alias || c.label || c.key }}</option>
        </select></label>
        <label v-if="active === 'smart'">核对范围 <select v-model="channel" data-testid="smart-channel">
          <option value="print">直接打印</option><option value="pdf">PDF</option>
          <option value="images">逐张图片</option><option value="all">全部出片方式</option>
        </select></label>
        <p v-if="loading" role="status">正在核对记录…</p>
        <p v-if="problem" class="warn" role="alert">{{ problem }}</p>
        <template v-if="report">
          <p v-if="report.front?.note" class="warn">{{ report.reverse ? '正面 · ' : '' }}{{ report.front.note }}</p>
          <p v-if="report.reverse?.note" class="warn">背面 · {{ report.reverse.note }}</p>
          <template v-if="active === 'duplex'">
            <div class="previews">
              <figure v-for="(sheet,i) in sheets" :key="i">
                <figcaption>{{ i ? (back?.fixedOnly ? '背面 · 所有人相同' : '背面') : '正面' }} · 第 {{ page * 2 + i + 1 }} 页</figcaption>
                <div :style="{ width: sheet.w * sheet.scale + 'px', height: sheet.h * sheet.scale + 'px' }">
                  <iframe :srcdoc="sheet.html" :title="i ? '背面预览' : '正面预览'" sandbox="" :width="sheet.w" :height="sheet.h"
                    :style="{ transform: 'scale(' + sheet.scale + ')' }" />
                </div>
              </figure>
            </div>
            <div class="row pager">
              <button :disabled="!page" @click="page--">上一张</button>
              第 {{ page + 1 }} / {{ report.front.photo.pageCount }} 张 · 共 {{ 2 * report.front.photo.pageCount }} 页
              <button :disabled="page + 1 >= report.front.photo.pageCount" @click="page++">下一张</button>
            </div>
            <p v-if="report.front.photo.paper.kind === 'grid'">背面已{{ report.axis === 'x' ? '左右' : '上下' }}对调格位，文字方向不变。</p>
            <p>预览和 PDF 使用模板原坐标。打印时请确认设备支持双面，并选{{ edge === 'longEdge' ? '长边' : '短边' }}翻页、实际大小。</p>
            <p v-if="offset">直接打印时两面均偏移 X {{ offset.x }} / Y {{ offset.y }} mm。</p>
            <footer>
              <button :disabled="disabled || printDisabled || !sheets.length" data-testid="duplex-print" @click="submit('print')">直接双面打印</button>
              <button class="primary" :disabled="disabled || !sheets.length" data-testid="duplex-pdf" @click="submit('pdf')">导出双面 PDF</button>
            </footer>
          </template>
          <template v-else-if="active === 'groups'">
            <p>按首次出现的顺序编号，每组从新的一页开始。空值归入「未填写」。</p>
            <div class="list">
              <div class="item" v-for="(g,i) in groups" :key="i">
                <strong>{{ i + 1 }} · {{ g.name }}</strong><span>{{ g.count }} 人 · {{ g.pages }} 页</span>
              </div>
            </div>
            <footer><span>{{ groups.length }} 个文件 · 共 {{ groups.reduce((n,g) => n + g.pages, 0) }} 页</span>
              <button class="primary" data-testid="group-export" :disabled="disabled || !groups.length" @click="submit('pdf')">选择位置并分组导出</button>
            </footer>
          </template>
          <template v-else>
            <p>按每个人最近一次正式出片核对当前模板。合并选择时每人只选一次。实际出纸情况请另行核实。</p>
            <p v-if="report.legacy" class="warn" data-testid="smart-legacy">{{ report.legacy }} 人只有旧版名单摘要，照片和版式请手动核对。</p>
            <p v-if="report.legacyFields" class="warn">{{ report.legacyFields }} 人使用旧版记录，按整行核对，可能包含仅资料变更。</p>
            <p v-if="!report.checked || report.skipped" class="warn">{{ !report.checked ? '暂无可核对的记录。' : '有 ' + report.skipped + ' 条历史无法核对。' }}历史被删除或过期也会显示为无记录，请先核实。</p>
            <div class="list">
              <div v-for="c in candidates" :key="c.key" class="item">
                <div>
                  <strong>{{ c.label }} · {{ c.ids.length }} 人</strong>
                  <small>{{ c.sample }}</small>
                  <template v-if="c.key === 'data-only'">
                    <small>当前模板的成品未变，默认不选。</small>
                    <details v-if="c.ids.length > 4">
                      <summary>查看名单</summary>
                      <PagedItems :items="c.ids" :size="12" v-slot="{ items }">
                        <small v-for="id in items" :key="id">第 {{ positions.get(id) + 1 }} 行 · {{ personLabel(id) }}</small>
                      </PagedItems>
                    </details>
                  </template>
                </div>
                <button :disabled="disabled || !c.ids.length" :data-testid="'pick-' + c.key" @click="select(c.ids)">选中</button>
              </div>
            </div>
            <p v-if="report.uncertain.length">中断的图片任务有已保存的文件，建议先在打印中心续出，避免重复。</p>
            <footer><span>替换当前范围，预览后再出片</span>
              <button class="primary" data-testid="smart-select" :disabled="disabled || !pending.length" @click="select(pending)">选中无记录和成品变更 · {{ pending.length }} 人</button>
            </footer>
          </template>
        </template>
      </section>
    </dialog>
  </div>
</template>

<style scoped>
.tools, .row, header, footer, .item, .previews { display: flex; align-items: center; gap: 10px; }
.tools { flex-wrap: wrap; gap: 6px; color: var(--accent-ink); font-size: 12px; }
button, select { color: inherit; border: 1px solid var(--line-strong); border-radius: 6px; background: var(--paper-card); font: inherit; padding: 6px 10px; }
.tools > button { font-weight: 600; }
select { max-width: 218px; }
dialog { color: var(--ink); background: var(--paper-card); width: min(660px, 94vw); padding: 0; margin: auto; max-height: 92vh; border: 1px solid var(--line); border-radius: 12px; font-size: 13px; }
dialog::backdrop { background: #16181c55; }
section { padding: 20px 24px; overflow-wrap: anywhere; }
header, footer, .item { justify-content: space-between; }
h2 { font-size: 18px; margin: 0; }
header button { border: 0; font-size: 20px; }
p, small, footer span { color: var(--ink-2); line-height: 1.65; }
p { margin: 10px 0; }
small { display: block; font-size: 12px; }
summary { cursor: pointer; margin-top: 4px; color: var(--accent-ink); }
.warn { color: var(--warn); }
.caption { margin: 0 0 16px; }
.back-actions { margin-top: 12px; }
.back-actions strong { color: var(--ink); }
.back-actions p { padding: 12px; border-radius: 8px; background: var(--paper); }
.row { flex-wrap: wrap; gap: 16px; }
.list, .previews { margin: 14px 0; background: var(--paper); border: 1px solid var(--line); border-radius: 8px; }
.list { max-height: 38vh; overflow: auto; }
.item { padding: 12px 14px; }
.item > :last-child { flex: none; }
.item + .item { border-top: 1px solid var(--line); }
.previews { padding: 12px; align-items: start; justify-content: space-around; min-height: 160px; overflow: auto; }
figure { margin: 0; }
figcaption { text-align: center; margin-bottom: 8px; }
figure div { background: white; overflow: hidden; box-shadow: 0 1px 5px #0002; }
iframe { border: 0; transform-origin: top left; pointer-events: none; }
.pager { justify-content: center; }
footer { border-top: 1px solid var(--line); padding-top: 14px; margin-top: 16px; }
button.primary:enabled { background: var(--cinnabar); border-color: var(--cinnabar); color: white; }
button:disabled { opacity: .54; }
</style>
