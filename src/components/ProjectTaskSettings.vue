<script setup>
import { computed, onMounted, shallowRef, ref } from 'vue'
import ColumnCondition from './ColumnCondition.vue'
import { modes, selectTaskRows } from '../../electron/project-task.cjs'
import { FORMATS, OUTPUT_DPI_VALUES } from '../../electron/export-formats.cjs'
import { photoModel } from '../../electron/photo-models.cjs'
import { toUserMessage } from '../../electron/user-error.cjs'

const props = defineProps({ task:Object, photos:Boolean, disabled:Boolean })
const emit = defineEmits(['change'])
const ds = shallowRef(null), presets = shallowRef([]), error = ref(''), photoError = ref('')
const output = computed(() => props.task.output)
function change(key, value) {
  const next = { ...props.task }
  if (value == null) delete next[key]
  else next[key] = value
  emit('change', next)
}
function field(key, value) { change('output', { ...output.value, [key]:value }) }
function format(kind) {
  change('output', { ...output.value, format:kind, quality:FORMATS[kind].quality })
}
function pickField(i, key) {
  const fields = [...(output.value.fields || ['',''])]
  fields[i] = key
  field('fields', fields.some(Boolean) ? fields : undefined)
}
const scope = computed(() => {
  if (!ds.value) return ''
  try {
    const indexes = selectTaskRows(props.task, ds.value)
    const col = ds.value.columns.find(c => /姓名|名字/.test(c.key)) || ds.value.columns[0]
    const names = indexes.slice(0,3).map(i => ds.value.rows[i][col?.key] || '第 ' + (i+1) + ' 行')
    return { text:'选中 ' + indexes.length + ' / ' + ds.value.rowCount + ' 人　' + names.join('、') + (indexes.length > 3 ? ' 等' : '') }
  } catch (err) { return { error:toUserMessage(err) } }
})
onMounted(async () => {
  try { ds.value = await window.printpress.getDataset(props.task.datasetId) }
  catch (err) { error.value = toUserMessage(err); return }
  if (!props.photos) return
  try {
    const { state, presets:all } = await window.printpress.getPhotoProcessing({ datasetId:ds.value.id })
    presets.value = [...(state?.enabled ? [{ name:'当前名单已应用的规则', recipe:state.recipe, model:state.model }] : []), ...all]
  } catch (err) { photoError.value = toUserMessage(err) }
})
function selectPhoto(el) {
  const preset = presets.value[el.value]
  if (preset) change('photo', { recipe:preset.recipe, model:preset.model || 'fast' })
  el.value = ''
}
</script>

<template>
  <p v-if="error" role="alert">{{ error }}</p>
  <p v-else-if="!ds" role="status">正在读取任务设置…</p>
  <fieldset v-else class="settings" :disabled="disabled" data-testid="project-settings">
    <ColumnCondition :model-value="task.when" @update:model-value="change('when', $event)" :columns="ds.columns"
      label="制作人员" placeholder="全部人员" default-op="eq" />
    <span :class="{ warn:scope.error }" aria-live="polite" data-testid="project-matches">{{ scope.error || scope.text }}</span>
    <label class="switch"><input type="checkbox" data-testid="project-set-output" :checked="!!output"
      @change="change('output', $event.target.checked ? {mode:'all', dpi:300, format:'png', quality:null} : null)"> 保存交付方式与出片设置</label>
    <template v-if="output">
      <div class="fields">
        <label>计入进度
          <select :value="output.mode" @change="field('mode', $event.target.value)" data-testid="project-mode">
            <option v-for="(name,key) in modes" :key="key" :value="key">{{ name }}</option>
          </select>
        </label>
        <label>分辨率
          <select :value="output.dpi" @change="field('dpi', $event.target.value)" data-testid="project-dpi">
            <option v-for="n in OUTPUT_DPI_VALUES" :key="n" :value="n">{{ n }} DPI</option>
            <option value="original">原图</option>
          </select>
        </label>
        <label>逐张图片
          <select :value="output.format" data-testid="project-format" @change="format($event.target.value)">
            <option v-for="(f,key) in FORMATS" :key="key" :value="key">{{ f.label }}</option>
          </select>
        </label>
        <label v-if="output.format !== 'png'">质量
          <input type="number" min="1" max="100" :value="output.quality" @input="field('quality', $event.target.value)" data-testid="project-quality">
        </label>
      </div>
      <div class="names">
        图片命名
        <select v-for="i in [0,1]" :key="i" :aria-label="'命名列 ' + (i+1)" :data-name-field="i" :value="output.fields?.[i] || ''"
          @change="pickField(i,$event.target.value)">
          <option value="">自动选择</option>
          <option v-for="c in ds.columns" :key="c.key" :value="c.key" :disabled="output.fields?.[1-i] === c.key">{{ c.alias || c.key }}</option>
        </select>
        <button v-if="output.fields" @click="field('fields', undefined)">重置</button>
      </div>
      <small>打开任务会带入这些设置。交付方式只决定哪些出片记录计入进度。原图模式下逐张图片按 300 DPI 导出。</small>
    </template>
    <template v-if="photos || task.photo">
      <div class="names">照片规则
        <select value="" @change="selectPhoto($event.target)" data-testid="project-photo">
          <option value="" disabled>{{ presets.length ? '从样板保存一份规则' : '请先在变量照片页应用或另存样板' }}</option>
          <option v-for="(p,i) in presets" :key="i" :value="i">{{ p.name }}</option>
        </select>
        <button v-if="task.photo" @click="change('photo',null)">移除规则</button>
      </div>
      <small v-if="task.photo">{{ task.photo.recipe.width }} × {{ task.photo.recipe.height }} px · {{ task.photo.recipe.cutout ? photoModel(task.photo.model).name : '保留背景' }} · 复制后可在新名单上预览并应用</small>
      <small v-if="photoError" role="alert">{{ photoError }}</small>
    </template>
  </fieldset>
</template>

<style scoped>
.settings { display:grid; min-width:0; margin:0 0 14px; padding:14px; border:1px solid var(--line); border-radius:9px; background:var(--paper); gap:10px; font-size:12px }
.switch,.names { display:flex; gap:8px; align-items:center; flex-wrap:wrap }
.fields { display:grid; grid-template-columns:repeat(auto-fit,minmax(106px,1fr)); gap:10px }
.fields label { display:grid; gap:5px; min-width:0 }
select,input[type=number] { min-width:0; max-width:100%; padding:6px; font:inherit; border-radius:5px; border:1px solid var(--line-strong); color:var(--ink); background:var(--input-bg) }
.names select { flex:1; min-width:90px }
span,small { color:var(--ink-2); font-size:12px; line-height:1.55 }
.warn { color:var(--warn) }
</style>
