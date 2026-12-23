<script setup>
import { computed, ref, shallowRef, watch, nextTick } from 'vue'
import AppIcon from './AppIcon.vue'
import ColumnCondition from './ColumnCondition.vue'
import OutputTemplateActions from './OutputTemplateActions.vue'
import { reviewOutput, hasOutput, usesRoster, paperLabel, fitPreview } from '../lib/review-output.js'
import { matchesCondition, validateCondition } from '../../electron/variable-fields.cjs'
import { toUserMessage } from '../../electron/user-error.cjs'

const props = defineProps({
  showTrigger: { type:Boolean, default:true },
  dataset: { type: Object, required: true },
  templateId: { type: String, required: true },
  templates: { type: Array, required: true },
  rows: Array, dpi: [String, Number], disabled: Boolean, pendingDraft: Boolean,
})
const emit = defineEmits(['export', 'create', 'refresh-templates'])
const visible = ref(false), modal = ref(null), search = ref(''), error = ref(''), list = ref(null)
const choices = ref([]), loading = ref(false)
const eligible = computed(() => props.templates.filter(t => t.datasetId === props.dataset.id && hasOutput(t)))
const matchedCount = computed(() => eligible.value.filter(usesRoster).length)
const parts = computed(() => choices.value.filter(p => p.included && !p.template.bundleIssue))
const results = computed(() => {
  const term = search.value.trim().toLowerCase()
  return choices.value.filter(({template}) => !term ||
    [template.name, ...template.bundleFields].some(value => String(value).toLowerCase().includes(term))).map(part => {
      const index = positions.value.get(part.template.id)
      return { part, template:part.template, index, item:plan.value[index] }
    })
})
const selected = computed(() => props.rows ? [...props.rows] : props.dataset.rows.map((_, i) => i))
const plan = computed(() => parts.value.map(part => {
  const template = part.template
  const rule = part.when
  let issue = ''
  if (part.filter && !rule) issue = '先选一列，再设置条件。'
  else {
    try { validateCondition(rule, props.dataset.columns) }
    catch (err) { issue = toUserMessage(err) }
  }
  const rows = issue ? [] : rule ? selected.value.filter(i => matchesCondition(rule, props.dataset.rows[i])) : selected.value
  if (!issue && !rows.length) issue = '没有匹配人员，请修改筛选条件或取消勾选。'
  return { template, rows, issue }
}))
const positions = computed(() => new Map(plan.value.map((item,i) => [item.template.id,i])))
const canReview = computed(() => !loading.value && plan.value.length > 1 && !plan.value.some(item => item.issue))
const coverage = computed(() => {
  // 全部人员共用模板时不必对每种模板重复统计整份名单。
  if (!parts.value.some(p => p.filter)) return { filtered:false, missed:[], repeated:[] }
  const counts = new Map()
  for (const part of plan.value) for (const i of part.rows) counts.set(i, (counts.get(i) || 0) + 1)
  const missed = selected.value.filter(i => !counts.has(i))
  const repeated = selected.value.filter(i => counts.get(i) > 1)
  return { covered: counts.size, missed, repeated, filtered:true }
})
function sample(indexes) {
  const columns = props.dataset.columns.slice(0, 2)
  return indexes.slice(0, 6).map(i => columns.map(c => props.dataset.rows[i][c.key]).filter(Boolean).join(' ') || '第 ' + (i+1) + ' 行')
    .join('、') + (indexes.length > 6 ? ' 等' : '')
}
function suggestions(rule) {
  if (!rule || ['empty','filled'].includes(rule.op)) return []
  const values = new Set()
  for (const i of selected.value) {
    const text = String(props.dataset.rows[i][rule.column] ?? '').trim()
    if (text) values.add(text)
    if (values.size >= 5) break
  }
  return [...values]
}
const progress = ref(0), checked = shallowRef(null)
const page = ref(1), preview = shallowRef(null), pageError = ref('')
const totalPages = computed(() => checked.value?.at(-1)?.last || 0)
const current = computed(() => checked.value?.find(item => page.value <= item.last))
let revision = 0
function edit() {
  revision++
  progress.value = 0
  checked.value = null
  preview.value = null
  error.value = ''
}
watch([plan, () => props.dataset, () => props.rows, () => props.dpi], edit, { flush: 'sync' })
let loadSeq = 0
async function open(createdId, projectTemplates, projectTasks) {
  const seq = ++loadSeq
  edit()
  search.value = ''
  visible.value = true
  loading.value = true
  await nextTick()
  if (seq !== loadSeq || !modal.value) return
  modal.value.showModal()
  try {
    // 每次打开重新读取保存的绑定关系。用户调过的顺序、勾选和筛选按模板 ID 保留。
    const templates = await window.printpress.listTemplates()
    if (seq !== loadSeq || !modal.value) return
    emit('refresh-templates', templates)
    await nextTick()
    if (seq !== loadSeq || !modal.value) return
    const candidates = new Map(eligible.value.map(t => [t.id, t]))
    // 项目任务明确指定顺序和模板。不能沿用先前临时勾选的额外模板或人员筛选。
    if (projectTemplates && projectTemplates.some(id => !candidates.has(id) || candidates.get(id).bundleIssue)) {
      choices.value = []
      error.value = '项目中的模板或名单已变化，请返回项目核对。'
      return
    }
    const previous = projectTemplates
      ? new Map(projectTemplates.map((id,i) => {
        const rule = projectTasks?.[i]?.when
        return [id, { template:candidates.get(id), included:true, filter:!!rule, when:rule ? { ...rule } : null }]
      }))
      : new Map(choices.value.map(p => [p.template.id, p]))
    const ordered = [...previous.keys()].filter(id => candidates.has(id))
    const added = eligible.value.filter(t => !previous.has(t.id))
    const rank = t => t.id === props.templateId ? 0 : usesRoster(t) ? 1 : t.bundleIssue ? 3 : 2
    ordered.push(...added.sort((a,b) => rank(a) - rank(b)).map(t => t.id))
    choices.value = ordered.map(id => {
      const template = candidates.get(id)
      const old = previous.get(id)
      const keepSelection = old && !old.template.bundleIssue && old.template.fixedOnly === template.fixedOnly
      const included = keepSelection ? old.included : !projectTemplates && (usesRoster(template) || id === props.templateId)
      return { template, when: old?.when || null, filter: !!old?.filter,
        included: !template.bundleIssue && (id === createdId || included) }
    })
    if (createdId && !candidates.has(createdId)) error.value = '刚保存的模板不可用，请检查名单关联。'
    if (createdId) {
      await nextTick()
      if (list.value) list.value.scrollTop = list.value.scrollHeight
    }
  } catch (err) {
    if (seq !== loadSeq) return
    choices.value = []
    error.value = '读取模板失败，' + toUserMessage(err)
  } finally { if (seq === loadSeq) loading.value = false }
}
function close() {
  loadSeq++
  edit()
  visible.value = false
  modal.value.close()
}
defineExpose({ open, close, isOpen: () => modal.value.open, showError: text => { error.value = text } })
function selectRoster(onlyCurrent) {
  choices.value = choices.value.map(p => ({ ...p, included: !p.template.bundleIssue &&
    (p.template.id === props.templateId || (!onlyCurrent && usesRoster(p.template))) }))
  search.value = ''
}
function reorder(part, delta) {
  const neighbor = parts.value[positions.value.get(part.template.id) + delta]
  if (!neighbor) return
  const a = choices.value.indexOf(part), b = choices.value.indexOf(neighbor)
  const next = [...choices.value]
  next[a] = neighbor
  next[b] = part
  choices.value = next
}
function toggleFilter(part) {
  part.filter = !part.filter
  part.when = null
}
async function review() {
  if (props.disabled || progress.value || !canReview.value) return
  search.value = ''
  const seq = ++revision
  error.value = ''
  const items = []
  let first = 1
  try {
    for (const [i, {template, rows}] of plan.value.entries()) {
      progress.value = i+1
      const rule = parts.value[i].when
      const payload = { datasetId: props.dataset.id, templateId:template.id, rows }
      const { photo, note } = await reviewOutput(template, payload)
      if (seq !== revision) return
      items.push({ template, rows, first, last:first + photo.pageCount - 1, note, part: {
        templateId:template.id, when:rule ? { ...rule } : null,
        recordIds:rows.map(row => props.dataset.recordIds[row]), preflightFingerprint:photo.fingerprint,
      } })
      first += photo.pageCount
    }
    page.value = 1
    checked.value = items
  } catch (err) {
    if (seq === revision) error.value = toUserMessage(err)
  } finally { if (seq === revision) progress.value = 0 }
}

// 逐页按对应模板的人员顺序渲染，整份 PDF 只在用户确认后生成。
watch([current,page], async ([item, number], _, onCleanup) => {
  preview.value = null
  pageError.value = ''
  if (!item) return
  let stale = false
  onCleanup(() => { stale = true })
  try {
    const result = await window.printpress.printGenerate({ datasetId:props.dataset.id, templateId:item.template.id,
      rows:item.rows, previewOnly:true, previewPage:number-item.first,
      outputDpi:props.dpi === 'original' ? 'original' : Number(props.dpi) })
    if (!stale) preview.value = fitPreview(result, 398, 278)
  } catch (err) { if (!stale) pageError.value = toUserMessage(err) }
})
function submit(splitByTemplate) {
  if (!preview.value || !checked.value || props.disabled) return
  const templateParts = checked.value.map(item => item.part)
  close()
  emit('export', { templateParts, splitByTemplate })
}
function jump(event) {
  const n = event.target.valueAsNumber
  if (Number.isInteger(n)) page.value = Math.max(1, Math.min(n, totalPages.value))
  event.target.value = page.value
}
</script>

<template>
  <div class="bundle">
    <button v-show="showTrigger" data-testid="template-bundle" class="trigger" title="将多个模板合并为一份 PDF，或按模板分别导出" :disabled="disabled" @click="open()">
      <AppIcon name="copy" :size="14" />联合 PDF<span v-if="matchedCount >= 2" class="badge">{{ matchedCount }}</span>
    </button>
    <dialog ref="modal" aria-labelledby="bundle-title" @cancel.prevent="close" @click.self="close">
      <section v-if="visible">
        <header>
          <div>
            <h2 id="bundle-title">联合 PDF</h2>
            <p>预览后可合并为一份 PDF，或按模板分别保存到同一文件夹。正反面配对请用「双面打印」。</p>
          </div>
          <button class="close" @click="close" aria-label="关闭" data-testid="bundle-close"><AppIcon name="close" /></button>
        </header>
        <div class="steps">
          <span :class="{ here: !checked }"><b>1</b> 确认模板和人员</span><i></i>
          <span :class="{ here: checked }"><b>2</b> 核对并导出</span>
          <span class="source" :title="dataset.name">{{ dataset.name }} · 本次 {{ selected.length }} 人</span>
        </div>
        <fieldset v-if="!checked" :disabled="disabled || !!progress || loading" class="picker">
          <div class="controls">
            <strong v-if="loading" role="status">正在读取已保存的模板…</strong>
            <strong v-else data-testid="bundle-detected">匹配到 {{ matchedCount }} 个名单模板</strong>
            <button class="link" data-testid="bundle-all" @click="selectRoster(false)">全选名单模板</button>
            <button class="link" data-testid="bundle-only" @click="selectRoster(true)">只选当前</button>
            <input v-if="choices.length > 4" type="search" v-model="search" placeholder="搜索模板或字段" aria-label="搜索模板或字段">
          </div>
          <p class="instructions">勾选要合并的模板，按序号输出。默认每人各一份，可按班级、奖项等筛选人员。</p>
          <div ref="list" class="cards">
            <template v-if="!loading">
              <article v-for="{part,template,item,index} in results" :key="template.id"
                :data-template="template.id" :data-testid="item ? 'bundle-part' : 'bundle-option'"
                :class="{included: item, unavailable: template.bundleIssue}">
                <div class="card-head">
                  <label>
                    <input type="checkbox" data-testid="bundle-check" :aria-label="template.name" v-model="part.included" :disabled="!!template.bundleIssue">
                    <span>
                      <strong>{{ template.name }}</strong>
                      <small v-if="template.id===templateId" class="current">当前模板</small>
                      <small v-if="template.overprint" class="current">套打</small>
                      <small v-if="template.bundleIssue" class="meta warn">{{ template.bundleIssue }}</small>
                      <small v-else class="meta">{{ template.fixedOnly ? '固定底图 · 每人同一张图' : template.bundleFields.join('、') }} · {{ paperLabel(template) }}</small>
                    </span>
                  </label>
                  <template v-if="item">
                    <div class="audience">
                      <span>{{ part.filter ? '已匹配' : '全部' }} {{ item.rows.length }} 人</span>
                      <button class="link" data-testid="bundle-filter" @click="toggleFilter(part)">{{ part.filter ? '取消筛选' : '筛选人员' }}</button>
                    </div>
                    <div class="sort">
                      <b :aria-label="'第 ' + (index+1) + ' 个模板'">{{ index+1 }}</b>
                      <button :disabled="!index || !!search.trim()" aria-label="上移模板" title="上移" @click="reorder(part,-1)">↑</button>
                      <button :disabled="index===parts.length-1 || !!search.trim()" aria-label="下移模板" title="下移" @click="reorder(part,1)">↓</button>
                    </div>
                  </template>
                  <small v-else-if="!template.bundleIssue">{{ template.fixedOnly ? '可手动勾选' : '未选' }}</small>
                </div>
                <div v-if="item && part.filter" class="filter">
                  <ColumnCondition v-model="part.when" label="按" placeholder="选择名单列" default-op="eq" :columns="dataset.columns" />
                  <div class="values" v-if="suggestions(part.when).length">
                    <button v-for="v in suggestions(part.when)" :title="v" :key="v" @click="part.when.value=v">{{ v }}</button>
                  </div>
                </div>
                <p v-if="item?.issue" class="warn">{{ item.issue }}</p>
              </article>
              <p v-if="search.trim() && !results.length">没有找到匹配的模板或字段。清空搜索可查看全部模板。</p>
              <p v-else-if="search.trim()">搜索只改变显示范围。清空搜索后可调整顺序。</p>
              <p class="placeholder" v-else-if="choices.filter(p => !p.template.bundleIssue).length < 2 && !error">
                联合 PDF 需要同一份名单下的两份独立模板。如果只保存了底图工程，请点「复制当前模板」，应用另一份工程，再点「保存并加入联合 PDF」。
              </p>
            </template>
          </div>
          <div class="create-area">
            <OutputTemplateActions :pending="pendingDraft" @create="emit('create', $event)" />
            <small>新模板自动关联当前名单</small>
          </div>
        </fieldset>
        <div v-else class="workspace review">
          <aside>
            <h3>共 {{ totalPages }} 页 <small>点击模板查看对应页面</small></h3>
            <div class="choices">
              <button v-for="(item,i) in checked" :key="item.template.id" class="choice" :class="{ chosen: item===current }"
                data-testid="bundle-section" @click="page=item.first">
                <span>{{ i + 1 }} · {{ item.template.name }}
                  <small>第 {{ item.first === item.last ? item.first : item.first + '–' + item.last }} 页 · {{ item.rows.length }} 人</small>
                  <small>{{ paperLabel(item.template) }}{{ item.template.fixedOnly ? ' · 固定图' : item.template.overprint ? ' · 套打' : '' }}</small>
                  <small v-if="item.note" class="warn">{{ item.note }}</small>
                </span>
              </button>
            </div>
            <p>按模板分开时，每份 PDF 包含该模板的所有匹配人员。文件按上方顺序编号，重名自动加序号。</p>
          </aside>
          <div class="page-preview">
            <div class="paper">
              <div v-if="preview" :style="{ width: preview.w*preview.scale+'px', height: preview.h*preview.scale+'px' }">
                <iframe sandbox="" title="联合 PDF 当前页" :srcdoc="preview.html" :width="preview.w" :height="preview.h"
                  :style="{ transform:'scale(' + preview.scale + ')' }" />
              </div>
              <p v-else-if="pageError" role="alert" class="warn">{{ pageError }}</p>
              <p v-else>正在生成第 {{ page }} 页…</p>
            </div>
            <div class="pager">
              <button :disabled="page===1" @click="page--">上一页</button>
              <label>第 <input type="number" aria-label="跳转到 PDF 页码" data-testid="bundle-page" min="1" :max="totalPages"
                :value="page" @change="jump" @keydown.enter.prevent="jump"> / {{ totalPages }} 页</label>
              <button :disabled="page===totalPages" @click="page++">下一页</button>
            </div>
          </div>
        </div>
        <p v-if="error" class="error" role="alert">{{ error }}</p>
        <footer>
          <div data-testid="bundle-count" class="count">
            <template v-if="loading">正在匹配名单字段…</template>
            <template v-else-if="parts.length < 2">已选 {{ parts.length }} 个模板 · 请至少勾选 2 个模板</template>
            <template v-else-if="!coverage.filtered">已选 {{ parts.length }} 个模板 · 每人 {{ parts.length }} 份 · 共 {{ selected.length * parts.length }} 份</template>
            <template v-else>覆盖 {{ coverage.covered }} / {{ selected.length }} 人 · {{ coverage.repeated.length }} 人匹配多个模板 · <strong :class="{ warn: coverage.missed.length }">{{ coverage.missed.length }} 人未匹配</strong></template>
            <small v-if="coverage.missed.length" class="warn">以下人员不会导出　{{ sample(coverage.missed) }}</small>
            <small v-else-if="coverage.filtered && coverage.repeated.length">将获得多份　{{ sample(coverage.repeated) }}</small>
          </div>
          <button v-if="checked" @click="edit">返回修改</button>
          <button v-if="checked" class="split-export" data-testid="bundle-split" :disabled="disabled || !preview" @click="submit(true)">
            <AppIcon name="folder" :size="15" />按模板分开导出 · {{ checked.length }} 份
          </button>
          <button v-if="checked" class="primary" data-testid="bundle-export" :disabled="disabled || !preview" @click="submit(false)">
            <AppIcon name="download" :size="15" />导出联合 PDF · {{ totalPages }} 页
          </button>
          <button v-else data-testid="bundle-review" class="primary" :disabled="disabled || !!progress || !canReview" @click="review">
            {{ progress ? '正在检查 ' + progress + ' / ' + parts.length : '确认并预览 PDF' }}
          </button>
        </footer>
      </section>
    </dialog>
  </div>
</template>

<style scoped>
.bundle { min-width: 0; color: var(--ink); font-size: 13px; }
button, input { font: inherit; }
button { display: inline-flex; align-items: center; gap: 5px; padding: 6px 10px; }
button:not(:disabled):hover { color: var(--accent-ink); }
.trigger { font-size: 12px; font-weight: 600; color: var(--accent-ink); }
.badge { background: var(--cinnabar-soft); border-radius: 10px; padding: 1px 6px; font-size: 11px; }
dialog { padding: 0; width: min(880px, 95vw); max-height: 94vh; margin: auto; background: var(--paper-card); color: var(--ink); border: 1px solid var(--line); border-radius: 14px; box-shadow: 0 16px 60px #16161724; }
dialog::backdrop { background: #16181c55; }
section { padding: 20px 24px 0; overflow-wrap: anywhere; }
header, .steps, footer, .card-head, .audience, .pager, .controls, .sort, .create-area { display: flex; align-items: center; gap: 8px; }
header { justify-content: space-between; align-items: start; }
h2, h3 { margin: 0; font-weight: 650; }
h2 { font-size: 19px; }
h3 { font-size: 14px; }
p, small { font-size: 12px; line-height: 1.65; color: var(--ink-2); }
p { margin: 6px 0; }
small { font-weight: 400; }
h3 small { margin-left: 5px; }
.close, .link { background: transparent; border-color: transparent; }
.steps { padding: 10px 0 14px; color: var(--ink-2); }
.steps span:not(.source) { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
b { display: inline-grid; place-items: center; border-radius: 50%; width: 22px; height: 22px; font-size: 12px; background: var(--paper); border: 1px solid var(--line); flex: none; }
.here, .chosen, .link { color: var(--accent-ink); }
.here { font-weight: 600; }
.here b { background: var(--accent-solid); border-color: transparent; color: var(--on-accent); }
.steps i { width: 34px; border-top: 1px solid var(--line-strong); }
.source { margin-left: auto; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-size: 12px; }
.workspace { display: grid; grid-template-columns: minmax(272px, 36%) minmax(0, 1fr); height: clamp(310px, 48vh, 430px); min-width: 0; padding: 0; margin: 0; border: 1px solid var(--line); border-radius: 10px; overflow: hidden; }
aside, .page-preview { display: flex; flex-direction: column; padding: 15px; min-width: 0; min-height: 0; overflow: auto; }
aside { background: var(--paper); border-right: 1px solid var(--line); gap: 10px; }
input { width: 100%; border: 1px solid var(--line-strong); border-radius: 6px; background: var(--input-bg); color: var(--ink); padding: 7px; }
.choices { overflow: auto; flex: 1 1 auto; min-height: 68px; }
.choice { width: 100%; justify-content: space-between; text-align: left; padding: 10px 12px; margin-bottom: 7px; border-color: var(--line); line-height: 1.5; }
.choice span { min-width: 0; }
.choice small, .count small { display: block; }
.chosen { border-color: var(--cinnabar); background: var(--cinnabar-soft); }
.picker { min-width: 0; margin: 0; padding: 14px; border: 1px solid var(--line); background: var(--paper); border-radius: 10px; }
.controls { flex-wrap: wrap; }
.controls strong { margin-right: 8px; font-size: 14px; }
.controls input { width: 190px; margin-left: auto; }
.controls .link { font-size: 12px; }
.instructions { margin: 2px 0 7px; }
.cards { max-height: min(42vh, 420px); overflow: auto; min-height: 70px; }
.create-area { margin-top: 10px; flex-wrap: wrap; }
article { border: 1px solid var(--line); padding: 11px 13px; margin-bottom: 7px; border-radius: 8px; background: var(--paper-card); }
article.included { background: var(--input-bg); border-color: color-mix(in srgb, var(--cinnabar) 42%, var(--line)); }
.card-head label { display: flex; align-items: center; gap: 12px; flex: 1; min-width: 0; cursor: pointer; }
.card-head label span { min-width: 0; }
.card-head input { flex: none; width: 17px; height: 17px; margin: 0; cursor: pointer; accent-color: var(--accent-solid); }
.unavailable label, .unavailable input { cursor: default; color: var(--ink-2); }
.card-head .current { margin-left: 6px; font-size: 11px; color: var(--accent-ink); }
.meta { display: block; margin-top: 3px; }
.card-head button { padding: 4px 8px; font-size: 12px; }
.card-head button:disabled { opacity: .5; }
.audience { color: var(--ink-2); font-size: 12px; }
.sort { padding-left: 12px; margin-left: 6px; border-left: 1px solid var(--line); }
.sort b { background: var(--cinnabar-soft); color: var(--accent-ink); border-color: transparent; }
.link { padding: 4px; }
.filter { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin: 8px 0 0 29px; border-top: 1px solid var(--line); padding-top: 10px; }
.values { display: flex; gap: 5px; flex-wrap: wrap; }
.values button { display: block; white-space: nowrap; text-overflow: ellipsis; overflow: hidden; max-width: 110px; padding: 3px 7px; font-size: 12px; }
.placeholder { padding: 16px; text-align: center; color: var(--ink-2); border: 1px dashed var(--line-strong); border-radius: 8px; }
.review { height: clamp(370px, 51vh, 446px); }
.paper { flex: 1; display: grid; place-items: center; padding: 8px; background: var(--paper); overflow: auto; border-radius: 6px; }
.paper div { overflow: hidden; background: white; box-shadow: 0 1px 5px #0002; }
iframe { border: 0; transform-origin: top left; pointer-events: none; }
.pager { justify-content: center; margin-top: 10px; }
.pager input { width: 74px; text-align: center; padding: 6px; }
.warn { color: var(--warn); }
.error { padding: 7px 12px; background: var(--danger-soft); color: var(--danger); border-radius: 6px; }
footer { padding: 16px 0; flex-wrap: wrap; }
.split-export { color: var(--accent-ink); border-color: var(--accent-solid); font-weight: 600; padding: 9px 12px; }
.count { flex: 1; min-width: 0; font-size: 12px; }
.count small { margin-top: 3px; max-height: 42px; overflow: auto; }
.primary { font-weight: 600; padding: 9px 15px; }
.primary:enabled, .primary:enabled:hover { border-color: var(--accent-solid); background: var(--accent-solid); color: var(--on-accent); }
@media (max-width: 740px) {
  section { padding: 12px 12px 0; }
  .workspace { display: flex; flex-direction: column; height: auto; }
  aside { border-right: 0; border-bottom: 1px solid var(--line); }
  .choices { max-height: 140px; }
  .cards { max-height: 40vh; }
  .card-head { flex-wrap: wrap; }
  .card-head label { flex-basis: 100%; }
  .sort { margin-left: auto; }
  .controls input { margin-left: 0; }
  footer { flex-wrap: wrap; }
  .count { flex-basis: 100%; }
}
</style>
