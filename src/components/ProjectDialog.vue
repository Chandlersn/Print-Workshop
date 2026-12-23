<script setup>
import { ref, shallowRef, computed, onMounted } from 'vue'
import WorkflowDialog from './WorkflowDialog.vue'
import ProjectList from './ProjectList.vue'
import AppIcon from './AppIcon.vue'
import { displayedDatasetId } from '../lib/active-dataset.js'
import { toUserMessage } from '../../electron/user-error.cjs'

const props = defineProps({ initial:{ type:Object, required:true } })
const emit = defineEmits(['close', 'import', 'apply', 'preview', 'project'])
const page = ref(props.initial.projectId && !props.initial.templateId ? 'projects' : 'scene')
const locked = ref(false), editing = ref(false), list = ref(null)
const templates = shallowRef([]), datasets = shallowRef([])
const sceneId = ref(''), roster = ref(''), error = ref(''), loading = ref(true)
const builtins = computed(() => templates.value.filter(t => t.origin === 'builtin'))
const selected = computed(() => builtins.value.find(t => t.id === sceneId.value))
const source = computed(() => datasets.value.find(d => d.id === roster.value))
const projectId = ref(props.initial.projectId)
function remember(id) {
  projectId.value = id
  emit('project', id)
}
async function reloadTemplates() {
  try { templates.value = await window.printpress.listTemplates() }
  catch (err) { error.value = '项目已复制。刷新模板失败，请重新打开项目。' + toUserMessage(err) }
}
function close() {
  if (editing.value) list.value?.cancel()
  else emit('close')
}
onMounted(async () => {
  try {
    const [all, sheets] = await Promise.all([window.printpress.listTemplates(), window.printpress.listDatasets()])
    templates.value = all
    // 同名、同行数的名单也要能区分。序号仅用于显示，打开和保存都用 ID。
    datasets.value = sheets.map((d,i) => ({ ...d, label:(i+1) + '. ' + d.name + ' · ' + d.rowCount + ' 人' +
      (d.source?.type === 'demo' ? '（示例）' : '') }))
    sceneId.value = builtins.value.find(t => t.id === props.initial.templateId)?.id || builtins.value[0]?.id || ''
    const id = props.initial.datasetId || displayedDatasetId.value
    roster.value = sheets.find(d => d.id === id && d.rowCount)?.id ||
      sheets.find(d => d.source?.type === 'demo')?.id || ''
  } catch (err) { error.value = toUserMessage(err) }
  finally { loading.value = false }
})
</script>

<template>
  <WorkflowDialog title="制作与项目" icon="folder" :width="900" :locked="locked" @close="close" data-testid="workspace">
    <div class="switcher">
      <button v-for="(label,key) in { scene:'快速制作', projects:'我的项目' }" :key="key"
        :data-testid="'workspace-' + key" :aria-pressed="page === key" :disabled="locked || editing"
        @click="page = key">{{ label }}</button>
    </div>
    <p v-if="loading" role="status">正在读取名单和模板…</p>
    <p v-else-if="error" role="alert">{{ error }}</p>
    <template v-else-if="page === 'scene'">
      <p v-if="!builtins.length">没有可用的内置版式。可以在「模板」页制作自己的版式，再加入项目。</p>
      <template v-else>
        <h3>1　选择要制作的成品</h3>
        <div class="scenes">
          <button v-for="t in builtins" :key="t.id" :data-scene="t.id"
            :aria-pressed="sceneId === t.id" @click="sceneId = t.id">
            <img v-if="t.preview" :src="'pp://media/' + t.preview" alt="">
            <b>{{ t.name }}</b><small>{{ t.format }}</small>
          </button>
        </div>
        <h3>2　选择名单</h3>
        <div class="choose">
          <select v-model="roster" aria-label="制作名单" data-testid="scene-roster">
            <option disabled value="">选择一份名单</option>
            <option v-for="d in datasets" :key="d.id" :disabled="!d.rowCount" :value="d.id">{{ d.label }}</option>
          </select>
          <button class="btn-ghost" data-testid="scene-import" @click="emit('import', sceneId)"><AppIcon name="upload" :size="15"/> 导入新名单</button>
        </div>
        <p>版式需要 {{ selected?.bundleFields.join('、') }}。表头不同时可以逐项对照，无需修改原表。</p>
        <footer>
          <span>{{ source?.source?.type === 'demo' ? '当前是示例名单，可先查看排版效果。' : '核对排版后另存为常用模板，再到打印中心出片。' }}</span>
          <button class="btn-primary" data-testid="scene-apply" :disabled="!source?.rowCount || !selected"
            @click="emit('apply', { datasetId:roster, templateId:sceneId })">套用版式</button>
        </footer>
      </template>
    </template>
    <ProjectList v-else ref="list" :datasets="datasets" :templates="templates" :initial-id="projectId"
      @busy="locked = $event" @editing="editing = $event" @select="remember" @reload-templates="reloadTemplates"
      @preview="emit('preview', $event)" />
  </WorkflowDialog>
</template>

<style scoped>
.switcher { display:flex; border-bottom:1px solid var(--line); gap:18px; margin-bottom:18px }
.switcher button { padding:6px 4px 10px; font-weight:600; border:0; border-bottom:2px solid transparent; border-radius:0; background:none }
.switcher [aria-pressed=true] { border-color:var(--cinnabar); color:var(--accent-ink) }
h3 { font-size:14px; margin:20px 0 12px }
.scenes { display:grid; grid-template-columns:repeat(auto-fit,minmax(135px,1fr)); gap:10px }
.scenes button { min-width:0; white-space:normal; padding:9px; text-align:left; border-radius:10px }
.scenes button[aria-pressed=true] { border-color:var(--cinnabar); box-shadow:inset 0 0 0 1px var(--cinnabar); background:var(--cinnabar-soft) }
.scenes img { width:100%; height:90px; display:block; object-fit:contain; margin-bottom:10px }
small { color:var(--ink-2); display:block; margin:6px 0 2px }
.choose { display:flex; gap:10px }
.choose select { min-width:0; flex:1 }
footer { border-top:1px solid var(--line); padding-top:16px }
footer span { margin-right:auto; color:var(--ink-2) }
</style>
