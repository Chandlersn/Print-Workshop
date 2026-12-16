<script setup>
import { ref, onMounted, onBeforeUnmount } from 'vue'
import WorkflowDialog from './WorkflowDialog.vue'
import { formatBytes } from '../lib/format-bytes.cjs'
import { toUserMessage } from '../../electron/user-error.cjs'
const emit = defineEmits(['close'])
const busy = ref(''), progress = ref(null), result = ref(null), error = ref(''), activating = ref(false)
const canceling = ref(false)
const phases = { verify:'核验素材与打印记录', recheck:'复核文件', copy:'复制文件' }
const api = window.printpress
let stop
onMounted(() => {
  stop = api.onWorkspaceProgress(p => { if (busy.value) progress.value = p })
})
onBeforeUnmount(() => stop?.())
async function cancel() {
  if (canceling.value) return
  canceling.value = true
  try { await api.cancelWorkspace() }
  catch (err) { error.value = toUserMessage(err); canceling.value = false }
}
async function run(action) {
  if (busy.value) return
  error.value = ''
  progress.value = null
  canceling.value = false
  if (action !== 'activate') result.value = null
  busy.value = { backup: '正在备份', restore: '正在恢复', activate: '正在复核恢复目录' }[action]
  try {
    const r = await api[action + 'Workspace']()
    if (r.canceled) return
    if (action === 'activate') {
      activating.value = true
      await api.relaunchApp()
    } else result.value = { ...r, action }
  } catch (err) { error.value = toUserMessage(err) }
  finally { busy.value = '' }
}
</script>
<template>
  <WorkflowDialog title="备份与恢复" icon="history" :width="570" :locked="!!busy" @close="emit('close')">
    <p>请先保存正在编辑的内容。备份包括名单、照片、底图、模板、上传字体、历史归档、原件回收站和外置素材。未保存的草稿、撤销记录和目录外的导出成品不在备份内。</p>
    <p>备份未加密，请妥善保管。请仅恢复可信来源的备份。恢复时会创建新目录，原数据会保留。</p>
    <section v-if="busy" role="status">
      <div class="stage">
        <b>{{ canceling ? '正在取消…' : busy }}</b>
        <button class="btn btn-mini" :disabled="canceling" @click="cancel">取消</button>
      </div>
      <template v-if="progress">
        {{ phases[progress.phase] }} <span v-if="progress.total">{{ progress.count }} / {{ progress.total }}</span>
        <progress :aria-label="phases[progress.phase]" :value="progress.total ? progress.count : undefined" :max="progress.total || 1" />
      </template>
    </section>
    <section v-else-if="activating">已设置恢复目录，请重启批印坊。</section>
    <template v-else>
      <footer><button class="btn" @click="run('restore')">恢复到新目录</button><button class="btn-primary" @click="run('backup')">创建本地备份</button></footer>
      <section v-if="result" role="status">
        <strong>{{ result.action === 'backup' ? (result.missingCount ? '已备份现有文件' : '备份完成') : '副本已恢复，当前目录未切换' }}</strong>
        <p v-if="result.missingCount" role="alert">备份前已缺少 {{ result.missingCount }} 个素材原件，详见备份目录中的《缺失素材清单.txt》。重新导入相同原图可恢复关联。</p>
        <p>{{ result.count }} 个文件 · {{ formatBytes(result.bytes) }} · 文件已校验<br>{{ result.path }}</p>
        <template v-if="result.canSwitch">
          <p>切换前请保存工作。切换后再次启动时会使用恢复的副本。</p>
          <button class="btn" @click="run('activate')">复核并切换到副本，立即重启</button>
        </template>
        <p v-else-if="result.action==='restore'">当前使用环境变量指定目录。外置原件已合入副本的 design-assets 文件夹。使用副本时请将 PRINTPRESS_DATA_DIR 指向上方目录，并取消 PRINTPRESS_ASSET_DIR。</p>
      </section>
    </template>
    <p v-if="error" role="alert">{{ error }}</p>
  </WorkflowDialog>
</template>
<style scoped>
section { margin-top:16px; padding:14px; border:1px solid var(--line); border-radius:10px; background:var(--paper); overflow-wrap:anywhere }
.stage { display:flex; justify-content:space-between; align-items:center; margin-bottom:8px }
span { float:right; font-variant-numeric:tabular-nums }
</style>
