<script setup>
import { computed, ref } from 'vue'
import PagedItems from './PagedItems.vue'
import { tableCsv, downloadCsv } from '../lib/export-csv.cjs'
import { modes } from '../../electron/project-task.cjs'

const props = defineProps({ report:Object, rows:Array, busy:Boolean, error:String, name:String })
defineEmits(['refresh','preview'])
const statusNames = { pending:'未出片', changed:'成品变更', uncertain:'待核实', done:'已出片' }
const expanded = ref(false), filter = ref(''), search = ref('')
const total = computed(() => props.report?.total)
const issues = computed(() => props.report?.tasks.filter(t => t.issue).length || 0)
const people = computed(() => {
  if (!expanded.value || !props.report) return []
  const key = search.value.trim().toLowerCase()
  return props.report.people.filter(row => (!key || (row.label + ' ' + (row.rowIndex+1)).toLowerCase().includes(key)) &&
    (!filter.value || row.items.some(i => i.status === filter.value)))
})
function show(status) {
  const close = expanded.value && filter.value === status
  expanded.value = !close
  search.value = ''
  filter.value = close ? '' : status
}
function download() {
  const columns = ['项目','名单','行号','姓名或标识','任务序号','材料','计入进度','出片状态','核对说明','签收']
  function line(index, status, row) {
    const task = props.rows[index]
    const stats = props.report.tasks[index]
    const note = stats.issue || (stats.photoPending ? '项目照片规则尚未应用' : status === 'uncertain' ? '请核对历史或已保存文件' : '')
    return [props.name,task.dataset?.label || '名单已删除',row ? row.rowIndex + 1 : '',row?.label,
      index + 1,task.template?.name || '模板已删除',modes[task.task.output?.mode || 'all'],statusNames[status] || '无法统计',note,'']
  }
  const data = props.report.people.flatMap(row => row.items.map(item => line(item.index,item.status,row)))
  props.report.tasks.forEach((task,index) => { if (task.issue) data.push(line(index)) })
  const name = props.name.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,60)
  downloadCsv(name + '-交付清单.csv',tableCsv(columns,data))
}
</script>

<template>
  <section class="progress" data-testid="project-progress">
    <div class="heading">
      <strong>交付进度</strong>
      <span v-if="total" data-testid="project-completion">{{ total.done }} / {{ total.total }} 份已出片</span>
      <button v-if="total" data-testid="project-csv" title="导出项目全部人员和异常任务，包含姓名和空白签收列" @click="download">导出全部 CSV</button>
      <button :disabled="busy" data-testid="project-refresh" @click="$emit('refresh')">{{ busy ? '核对中…' : '刷新' }}</button>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
    <template v-if="total">
      <progress aria-label="项目出片进度" :value="total.done" :max="total.total || 1" />
      <div class="metrics">
        <button v-for="(label,status) in statusNames" :key="status" :data-project-status="status"
          :aria-pressed="expanded && filter === status" :disabled="!total[status]" @click="show(status)">
          {{ label }} <b>{{ total[status] }}</b>
        </button>
        <button @click="show('')" :aria-pressed="expanded && !filter" data-testid="project-people">{{ expanded && !filter ? '收起明细' : '全部 ' + report.people.length + ' 人' }}</button>
      </div>
      <small v-if="issues" class="alert">另有 {{ issues }} 项任务无法统计，请查看下方原因。</small>
      <small>每人每种材料计一份。按现存正式记录核对，打印提交后仍需确认出纸和签收。</small>
      <div v-if="expanded" class="detail">
        <div class="heading">
          <b>{{ filter ? statusNames[filter] : '全部人员' }} · {{ people.length }} 人</b>
          <input type="search" v-model="search" placeholder="姓名或行号" aria-label="查找项目人员" data-testid="project-search">
          <button @click="expanded=false">收起</button>
        </div>
        <PagedItems :items="people" :size="12" v-slot="{items}">
          <div class="people">
            <div v-for="row in items" :key="JSON.stringify([row.datasetId,row.rowId])" class="person" :data-project-person="row.rowId">
              <div><b>{{ row.label }}</b><small>{{ rows[row.items[0].index]?.dataset?.label }} · 第 {{ row.rowIndex+1 }} 行</small></div>
              <div class="materials">
                <button v-for="item in row.items" :key="item.index" :class="item.status" :disabled="!!rows[item.index]?.issue"
                  title="仅预览此人" @click="$emit('preview',item.index,[row.rowId])">
                  {{ rows[item.index]?.template?.name }} · {{ statusNames[item.status] }}
                </button>
              </div>
            </div>
          </div>
        </PagedItems>
      </div>
    </template>
  </section>
</template>

<style scoped>
.progress { margin:14px 0; border:1px solid var(--line); padding:12px 14px; border-radius:10px; background:var(--paper); font-size:12px; font-variant-numeric:tabular-nums }
.heading,.metrics,.materials { display:flex; align-items:center; gap:8px; flex-wrap:wrap }
.heading strong { font-size:14px }
.heading span { color:var(--accent-ink); font-weight:600 }
.heading button:first-of-type,.metrics button:last-child { margin-left:auto }
progress { appearance:none; overflow:hidden; border-radius:8px }
progress::-webkit-progress-bar { background:var(--line) }
progress::-webkit-progress-value { background:var(--accent-solid, var(--accent-ink)); border-radius:8px }
button { font-size:12px; padding:5px 8px; background:var(--paper-card); white-space:normal }
.metrics { margin:12px 0 8px; gap:5px }
.metrics button[aria-pressed=true] { color:var(--accent-ink); background:var(--cinnabar-soft); border-color:currentColor }
.metrics b { margin-left:3px; font-size:14px }
small { display:block; line-height:1.6; color:var(--ink-2); font-size:12px }
.alert,.changed,.uncertain { color:var(--warn) }
.done { color:var(--ok) }
.detail { margin-top:10px; border-top:1px solid var(--line); padding-top:10px }
input { min-width:80px; flex:1; padding:6px; border:1px solid var(--line-strong); background:var(--input-bg); border-radius:6px; color:var(--ink) }
.people { max-height:245px; overflow:auto; margin-top:6px }
.person { display:grid; grid-template-columns:minmax(100px,32%) 1fr; gap:10px; border-top:1px solid var(--line); padding:8px 0 }
.materials { justify-content:end }
</style>
