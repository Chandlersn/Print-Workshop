<script setup>
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { hasOutput } from '../lib/review-output.js'
import { toUserMessage } from '../../electron/user-error.cjs'
import AppIcon from './AppIcon.vue'
import ProjectProgress from './ProjectProgress.vue'
import ProjectTaskSettings from './ProjectTaskSettings.vue'
import { describeRule, modes } from '../../electron/project-task.cjs'
import { photoModel } from '../../electron/photo-models.cjs'

const props = defineProps({ datasets:Array, templates:Array, initialId:String })
const emit = defineEmits(['select','preview','editing','busy','reload-templates'])
const projects = shallowRef([]), jobs = shallowRef([])
const currentId = ref(''), mode = ref('view'), busy = ref(false), loaded = ref(false)
const error = ref(''), historyError = ref(''), title = ref(''), addId = ref('')
const draft = ref([]), replacements = ref([])
const current = computed(() => projects.value.find(p => p.id === currentId.value))
const settings = ref(''), report = shallowRef(null), checking = ref(false), reviewError = ref('')
let revision = 0
async function review() {
  const token = ++revision, project = current.value
  report.value = null
  reviewError.value = ''
  checking.value = !!project?.tasks.length
  if (!checking.value) return
  try {
    const result = await window.printpress.reviewProject(project.id)
    if (token !== revision) return
    if (result.updatedAt !== project.updatedAt) throw Error('项目已更改，请重新打开核对。')
    report.value = result
  } catch (err) {
    if (token === revision) reviewError.value = toUserMessage(err)
  } finally { if (token === revision) checking.value = false }
}
watch(current, review, { flush:'sync' })
const dataById = computed(() => new Map(props.datasets.map(d => [d.id,d])))
const templateById = computed(() => new Map(props.templates.map(t => [t.id,t])))
const available = computed(() => {
  const selected = new Set(draft.value.map(t => t.templateId))
  return props.templates.filter(t => t.origin !== 'builtin' &&
    dataById.value.has(t.datasetId) && hasOutput(t) && !selected.has(t.id))
})
const rows = computed(() => (mode.value === 'edit' ? draft.value : current.value?.tasks || []).map((task,index) => {
  const t = templateById.value.get(task.templateId), ds = dataById.value.get(task.datasetId)
  const stats = mode.value === 'view' && report.value?.tasks[index]
  const issue = !ds ? '原名单已删除' : !t ? '原模板已删除' : t.datasetId !== ds.id ? '模板已换绑，请重新添加'
    : t.bundleIssue || (!ds.rowCount ? '名单为空' : !hasOutput(t) ? '模板无出片内容' : '') || stats?.issue ||
      (stats?.photoPending ? '请先预览并应用项目照片规则，或编辑任务移除规则' : '')
  return { task, template:t, dataset:ds, issue, stats, record:latest.value.get(task.datasetId)?.get(task.templateId) }
}))
function preview(index, ids, onlyPending = false) {
  const row = rows.value[index]
  if (row.issue || (row.task.photo && !row.stats)) return
  const { datasetId, templateId } = row.task
  emit('preview', { datasetId, templateId, projectTask:row.task, projectName:current.value.name,
    projectId:current.value.id, projectVersion:current.value.updatedAt, projectIds:ids, onlyPending })
}
function pending(index) {
  const ids = report.value.people.filter(row => row.items.some(item => item.index === index &&
    ['pending','changed'].includes(item.status))).map(row => row.rowId)
  if (ids.length) preview(index, ids, true)
}
function photoPreview(row) {
  emit('preview', { datasetId:row.task.datasetId, projectPhoto:{ ...row.task.photo, name:current.value.name + ' · ' + row.template.name } })
}
// 按名单分组，同名名单不能混用。组内某个任务失效时，不能静默跳过它。
const bundles = computed(() => {
  const groups = new Map()
  for (const row of rows.value) {
    const { datasetId, templateId } = row.task
    if (!groups.has(datasetId)) groups.set(datasetId, { datasetId, templateId, ids:[], tasks:[], issue:false })
    const group = groups.get(datasetId)
    group.ids.push(templateId)
    group.tasks.push(row.task)
    if (row.issue || (row.task.photo && !row.stats)) group.issue = true
  }
  return [...groups.values()].filter(g => g.ids.length > 1)
})
function move(index, delta) {
  const tasks = draft.value
  const [task] = tasks.splice(index, 1)
  tasks.splice(index + delta, 0, task)
}

// 每项只读这对名单和模板的最近正式记录。一次联合输出也要逐模板核对，不能用名单累计代替。
const latest = computed(() => {
  const result = new Map()
  for (const job of jobs.value) {
    if (job.trial) continue
    if (!result.has(job.datasetId)) result.set(job.datasetId, new Map())
    const tasks = result.get(job.datasetId)
    for (const id of [job.templateId, job.duplex?.backTemplateId]) {
      if (id && !tasks.has(id)) tasks.set(id, job)
    }
  }
  return result
})
function recordText(job) {
  if (historyError.value) return '记录暂不可用'
  if (!job) return '暂无出片记录'
  const date = new Date(job.createdAt).toLocaleDateString('zh-CN')
  if (job.status !== 'ok') {
    const state = job.status === 'canceled' ? '取消' : '失败'
    const saved = job.mode === 'images' && job.completedCount > 0 ? '，已保存 ' + job.completedCount + ' 张，待核实' : ''
    return date + ' · 上次任务' + state + saved
  }
  const action = { print:'已提交打印', pdf:'已导出 PDF', images:'已导出图片' }[job.mode] || '已出片'
  return date + ' · ' + action + (job.partial ? '（部分）' : ' ') + job.recordCount + ' 人'
}
watch(mode, next => emit('editing', next !== 'view'), { flush:'sync' })
function select(id) {
  currentId.value = id
  emit('select', id)
  cancel()
}
function cancel() {
  settings.value = ''
  error.value = ''
  mode.value = 'view'
  draft.value = []
  replacements.value = []
  addId.value = ''
}
defineExpose({ cancel })
onMounted(async () => {
  window.printpress.listJobs({ compact:true }).then(result => { jobs.value = result })
    .catch(err => { historyError.value = '读取打印历史失败，' + toUserMessage(err) })
  try {
    projects.value = await window.printpress.listProjects()
    select(projects.value.find(p => p.id === props.initialId)?.id || projects.value[0]?.id || '')
    loaded.value = true
  } catch (err) { error.value = toUserMessage(err) }
})
const creating = ref(false)
function edit(create) {
  creating.value = create
  title.value = create ? '' : current.value.name
  draft.value = create ? [] : JSON.parse(JSON.stringify(current.value.tasks))
  mode.value = 'edit'
}
function addTask() {
  const template = available.value.find(t => t.id === addId.value)
  if (!template) return
  draft.value.push({ datasetId:template.datasetId, templateId:template.id })
  addId.value = ''
}
function startCopy() {
  title.value = current.value.name + ' · 副本'
  replacements.value = [...new Set(current.value.tasks.map(t => t.datasetId))].map(from => ({ from, to:from }))
  mode.value = 'copy'
}
async function submit() {
  if (busy.value) return
  error.value = ''
  busy.value = true
  emit('busy', true)
  try {
    const project = current.value
    if (mode.value === 'delete') {
      await window.printpress.deleteProject(project.id)
      projects.value = projects.value.filter(p => p.id !== project.id)
      select(projects.value[0]?.id || '')
      return
    }
    const name = title.value.trim()
    const saved = mode.value === 'copy'
      ? await window.printpress.copyProject({ id:project.id, name,
          replacements:replacements.value.filter(r => r.from !== r.to).map(({from,to}) => ({from,to})) })
      : await window.printpress.saveProject({ ...(creating.value ? {} : { id:project.id }), name,
          tasks:JSON.parse(JSON.stringify(draft.value)) })
    const copied = mode.value === 'copy'
    projects.value = [saved, ...projects.value.filter(p => p.id !== saved.id)]
    select(saved.id)
    if (copied) emit('reload-templates')
  } catch (err) { error.value = toUserMessage(err) }
  finally { busy.value = false; emit('busy', false) }
}
</script>

<template>
  <p v-if="!loaded && !error" role="status">正在读取项目…</p>
  <div v-if="loaded" class="projects">
    <aside>
      <button class="btn-ghost new" :disabled="mode !== 'view'" @click="edit(true)" data-testid="project-new">
        <AppIcon name="add" :size="15" /> 新建项目
      </button>
      <button v-for="p in projects" :key="p.id" :data-project="p.id" :aria-pressed="currentId === p.id && !(mode === 'edit' && creating)"
        :disabled="mode !== 'view'" @click="select(p.id)">
        <b>{{ p.name }}</b><small>{{ p.tasks.length }} 项任务</small>
      </button>
    </aside>
    <section>
      <template v-if="mode === 'view' && !current">
        <h3>把同一场活动的材料放在一起</h3>
        <p>先在「快速制作」里把版式另存为常用模板，再新建项目。一个项目可以同时管理参会证、嘉宾桌牌和工作人员证等多项任务。</p>
      </template>
      <template v-else-if="mode === 'delete'">
        <h3>删除项目「{{ current.name }}」？</h3>
        <p>只移除这个项目及任务列表。名单、模板、出片历史和已导出的文件都会保留。</p>
      </template>
      <template v-else>
        <div v-if="mode === 'view'" class="line">
          <h3>{{ current.name }}</h3>
          <button data-testid="project-edit" @click="edit(false)">编辑</button>
          <button data-testid="project-copy" @click="startCopy">复制项目</button>
          <button class="btn-danger" data-testid="project-delete" @click="mode = 'delete'">删除</button>
        </div>
        <label v-else class="line">{{ mode === 'copy' ? '新项目名称' : '项目名称' }}
          <input type="text" v-model="title" :disabled="busy" placeholder="例如  春季教师培训" data-testid="project-name" />
        </label>
        <template v-if="mode === 'copy'">
          <p>选择新名单后会复制对应的模板。沿用原名单的任务会共享原模板，后续修改对两个项目都生效。</p>
          <label v-for="r in replacements" :key="r.from" class="replace">
            <b>{{ dataById.get(r.from)?.label || '原名单已删除' }}</b>
            <select v-model="r.to" :disabled="busy" :data-replace="r.from">
              <option :value="r.from">沿用原名单和模板</option>
              <option v-for="d in datasets.filter(d => d.id !== r.from)" :key="d.id" :value="d.id">{{ d.label }}</option>
            </select>
          </label>
          <p>筛选、出片设置和照片规则会一起复制。新名单需保留对应的表头和「印」设置，照片规则需预览后手动应用。沿用原名单和模板的任务共用出片记录。</p>
        </template>
        <template v-else>
          <template v-if="mode === 'edit'">
            <p>从常用模板添加任务，在「设置」中指定人员、交付方式和照片规则。移除任务会保留模板。</p>
            <div class="line">
              <select v-model="addId" :disabled="busy" aria-label="选择常用模板" data-testid="project-template">
                <option value="">{{ available.length ? '选择模板与关联名单' : '暂无可添加的常用模板' }}</option>
                <option v-for="t in available" :value="t.id" :key="t.id">
                  {{ t.name }}　/　{{ dataById.get(t.datasetId).label }}
                </option>
              </select>
              <button data-testid="project-add" :disabled="busy || !addId" @click="addTask">添加任务</button>
            </div>
          </template>
          <p v-else-if="!rows.length">暂无任务。点击「编辑」添加常用模板与对应名单。</p>
          <ProjectProgress v-else :key="current.id" :name="current.name" :report="report" :rows="rows" :busy="checking" :error="reviewError"
            @refresh="review" @preview="preview" />
          <p v-if="historyError" role="alert">{{ historyError }}</p>
          <div v-for="(row,i) in rows" :key="row.task.templateId + '/' + row.task.datasetId" :data-task="row.task.templateId">
            <div class="task line">
            <div>
              <b>{{ row.template?.name || '模板已删除' }}</b>
              <small>{{ row.dataset?.label || '名单已删除' }}</small>
              <small v-if="row.task.when || row.task.output">{{ describeRule(row.task.when) }}
                <template v-if="row.task.output"> · {{ modes[row.task.output.mode] }} · {{ row.task.output.dpi === 'original' ? '原图' : row.task.output.dpi + ' DPI' }} · {{ row.task.output.format.toUpperCase() }}</template>
              </small>
              <small v-if="row.task.photo">照片规则 · {{ row.task.photo.recipe.width }} × {{ row.task.photo.recipe.height }} px · {{ row.task.photo.recipe.cutout ? photoModel(row.task.photo.model).name : '保留背景' }}</small>
              <small v-if="row.issue" class="problem">{{ row.issue }}</small>
              <template v-else-if="mode === 'view'">
                <small v-if="row.stats" class="totals">已出片 {{ row.stats.done }} / {{ row.stats.total }} 份 · 待做 {{ row.stats.pending + row.stats.changed }} 份<span v-if="row.stats.uncertain"> · 待核实 {{ row.stats.uncertain }} 份</span></small>
                <small v-if="row.stats?.skipped" class="problem">有历史记录无法核实，请检查归档。</small>
                <small>最近记录 · {{ recordText(row.record) }}</small>
              </template>
            </div>
            <template v-if="mode === 'edit'">
              <button :disabled="busy || !row.dataset || !row.template" data-testid="project-configure"
                :aria-expanded="settings === row.task.templateId" @click="settings = settings === row.task.templateId ? '' : row.task.templateId">{{ settings === row.task.templateId ? '收起' : '设置' }}</button>
              <button aria-label="上移任务" title="上移任务" :disabled="busy || !i" @click="move(i,-1)">↑</button>
              <button aria-label="下移任务" title="下移任务" :disabled="busy || i === rows.length - 1" @click="move(i,1)">↓</button>
              <button :disabled="busy" @click="draft.splice(i,1)">移除</button>
            </template>
            <div v-else class="actions">
              <button :disabled="!!row.issue || (!!row.task.photo && !row.stats)" @click="preview(i)">
                <AppIcon name="eye" :size="15" /> 预览出片
              </button>
              <button v-if="row.stats?.pending || row.stats?.changed" data-testid="project-pending"
                class="btn-primary" :disabled="!!row.issue" @click="pending(i)">只做待办 {{ row.stats.pending + row.stats.changed }}</button>
              <button v-if="row.task.photo && row.template && row.dataset" @click="photoPreview(row)" data-testid="project-photo-preview">预览照片规则</button>
            </div>
            </div>
            <ProjectTaskSettings v-if="mode === 'edit' && settings === row.task.templateId" :task="row.task" :disabled="busy"
              :photos="!!row.template?.photoCount" @change="draft[i]=$event" />
          </div>
          <template v-if="mode === 'view'">
            <div v-for="group in bundles" :key="group.datasetId" class="task line">
              <div>
                <b>{{ dataById.get(group.datasetId)?.label || '名单已删除' }}</b>
                <small>{{ group.issue ? '请先修复这份名单下的异常任务。' : '按顺序带入 ' + group.ids.length + ' 个模板和各自的筛选条件。联合 PDF 统一使用首项分辨率，未设置时沿用打印中心。' }}</small>
              </div>
              <button data-testid="project-bundle" :disabled="group.issue"
                @click="emit('preview', { datasetId:group.datasetId, templateId:group.templateId, projectTemplates:group.ids, projectTasks:group.tasks, projectId:current.id, projectVersion:current.updatedAt })">
                <AppIcon name="copy" :size="15" /> 联合 PDF
              </button>
            </div>
          </template>
        </template>
      </template>
      <footer v-if="mode !== 'view'">
        <button class="btn-ghost" :disabled="busy" @click="cancel">取消</button>
        <button :class="mode === 'delete' ? 'btn-danger' : 'btn-primary'" data-testid="project-submit"
          :disabled="busy || (mode !== 'delete' && !title.trim())" @click="submit">
          {{ busy ? '处理中…' : mode === 'delete' ? '确认删除' : mode === 'copy' ? '创建副本' : '保存项目' }}
        </button>
      </footer>
    </section>
  </div>
  <p v-if="error" role="alert">{{ error }}</p>
</template>

<style scoped>
.projects { display:grid; grid-template-columns:minmax(145px, 25%) minmax(0,1fr); gap:22px; min-height:260px; overflow-wrap:anywhere }
aside { padding-right:14px; border-right:1px solid var(--line); max-height:55vh; overflow:auto }
aside button { display:block; width:100%; padding:10px; margin-bottom:6px; text-align:left; white-space:normal; border-color:transparent }
aside .new { text-align:center; border-color:var(--line-strong); margin-bottom:14px }
aside button[aria-pressed=true] { color:var(--accent-ink); background:var(--cinnabar-soft) }
.line { display:flex; align-items:center; gap:8px }
.line h3, .task > div:first-child, input, select { min-width:0; flex:1 }
.actions { display:flex; gap:6px; align-items:flex-end; flex-direction:column }
.actions button { font-size:12px }
.totals { color:var(--accent-ink); font-weight:600 }
input { border:1px solid var(--line-strong); background:var(--input-bg); border-radius:6px; padding:8px; color:var(--ink); font:inherit }
h3 { margin:4px 0; font-size:16px }
.task { border-top:1px solid var(--line); padding:14px 0 }
small { display:block; font-size:12px; color:var(--ink-2); margin-top:5px }
.problem { color:var(--danger) }
.replace { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1.3fr); align-items:center; gap:8px; margin:12px 0 }
</style>
