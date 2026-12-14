<script setup>
import { computed, ref, watch } from 'vue'
import WorkflowDialog from './WorkflowDialog.vue'
import { toUserMessage } from '../../electron/user-error.cjs'
const props = defineProps({ dataset:Object })
const emit = defineEmits(['close','applied'])
const busy = ref(false), failure = ref(''), report = ref(null)
const file = ref(''), sheets = ref([]), sheet = ref(''), header = ref(1), replaceEmpty = ref(false)
const key = ref(props.dataset.columns.find(c => /学号|编号|工号|考号|^ID$/i.test(c.key))?.key || props.dataset.columns[0]?.key)
const options = computed(() => ({
  datasetId:props.dataset.id, key:key.value, filePath:file.value, sheet:sheet.value,
  headerRow:Number(header.value)-1, replaceEmpty:replaceEmpty.value,
}))
watch(options, () => { report.value = null; failure.value = '' }, {flush:'sync'})
watch(sheet, name => { header.value = Math.max(1, (sheets.value.find(s => s.name===name)?.headerRow ?? 0)+1) })
async function run(mode) {
  if (busy.value) return
  busy.value = true
  failure.value = ''
  try {
    const api = window.printpress
    if (mode==='choose') {
      const r = await api.importDatasetDialog()
      if (r.canceled) return
      report.value = null
      file.value = ''
      sheets.value = /\.xlsx?$/i.test(r.filePath) ? (await api.inspectFile(r.filePath)).sheets : []
      sheet.value = sheets.value[0]?.name || ''
      header.value = Math.max(1,(sheets.value[0]?.headerRow ?? 0)+1)
      file.value = r.filePath
    } else if (mode==='preview') report.value = await api.previewMerge(options.value)
    else emit('applied', await api.applyMerge({ ...options.value, snapshot:report.value.snapshot }))
  } catch (e) { failure.value = toUserMessage(e,'更新失败，请检查表格'); report.value = null }
  finally { busy.value = false }
}
</script>
<template>
  <WorkflowDialog :title="'更新「' + dataset.name + '」'" icon="upload" :width="630" :locked="busy" @close="emit('close')">
    <p>按唯一字段匹配并更新同名列。保留原顺序、缺少的列和未出现的人员，新增人员排在末尾。</p>
    <fieldset :disabled="busy">
      <div><button class="btn" @click="run('choose')">选择更新表</button> {{ file.split(/[\\/]/).pop() }}</div>
      <div v-if="sheets.length">工作表 <select v-model="sheet" aria-label="工作表"><option v-for="s of sheets" :key="s.name">{{ s.name }}</option></select>
        表头行 <input type="number" v-model.number="header" min="1" aria-label="表头行" /></div>
      <div>唯一字段 <select v-model="key" aria-label="唯一字段"><option v-for="c of dataset.columns" :key="c.key" :value="c.key">{{ c.key }}</option></select>
        <label><input type="checkbox" v-model="replaceEmpty"> 用空白覆盖原值</label></div>
      <section v-if="report">
        <b>新增 {{ report.added }}　修改 {{ report.modified }}　未变 {{ report.unchanged }}　未出现 {{ report.absent }}</b>
        <p v-if="report.extra.length">忽略新列　{{ report.extra.join('、') }}</p>
        <p v-if="report.added">新增示例　{{ report.examples.added.join('、') }}</p>
        <p v-if="report.absent">保留示例　{{ report.examples.absent.join('、') }}</p>
        <div v-for="r of report.examples.modified" :key="r.value"><b>{{ r.value }}</b>
          <p v-for="c of r.changes" :key="c.key">{{ c.key }}　{{ c.before || '空' }} → {{ c.after || '空' }}</p>
        </div>
      </section>
      <p v-if="busy" role="status">正在处理更新表…</p>
      <p role="alert" v-if="failure">{{ failure }}</p>
      <footer><button class="btn-ghost" @click="emit('close')">取消</button>
        <button class="btn" :disabled="!file || !key || !Number.isInteger(header) || header<1" @click="run('preview')">预览差异</button>
        <button class="btn-primary" :disabled="!report || !(report.added+report.modified)" @click="run('apply')">确认更新</button></footer>
    </fieldset>
  </WorkflowDialog>
</template>
<style scoped>
fieldset { border:0; padding:0; margin:0; min-width:0 }
fieldset>div { overflow-wrap:anywhere; display:flex; align-items:center; gap:12px; margin-top:15px; flex-wrap:wrap }
input[type=number] { width:70px } select{max-width:min(260px,100%)}
section { border:1px solid var(--line); border-radius:10px; margin:16px 0; background:var(--paper); padding:14px; max-height:34vh; overflow:auto; overflow-wrap:anywhere }
section>div { border-top:1px solid var(--line); padding:8px 0 }
p { line-height:1.6; font-size:13px; margin:8px 0 } [role=alert]{color:var(--danger)}
</style>
