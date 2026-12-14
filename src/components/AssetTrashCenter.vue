<script setup>
import { computed, onMounted, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import WorkflowDialog from './WorkflowDialog.vue'
import { trashNav } from '../lib/asset-trash.js'
import { formatBytes } from '../lib/format-bytes.cjs'
import { toUserMessage } from '../../electron/user-error.cjs'

const api = window.printpress
const HOUR = 3600000
const dialog = ref(null), report = shallowRef(null), busy = ref(false)
const problem = ref(''), notice = ref(''), confirm = ref(null)
const mode = ref('all'), page = ref(0), perPage = 40
const items = computed(() => report.value?.items || [])
const eligible = computed(() => items.value.filter(item => item.expired))
const recommended = computed(() => items.value.filter(item => item.recommended))
const filtered = computed(() => mode.value === 'recommended' ? recommended.value : mode.value === 'expired' ? eligible.value : items.value)
const visible = computed(() => filtered.value.slice(page.value * perPage, (page.value + 1) * perPage))
const snoozed = computed(() => report.value?.snoozeUntil > Date.now())
const date = time => new Date(time).toLocaleDateString('zh-CN')
let timer, generation = 0, lastCheck = 0, disposed = false
function schedule() {
  clearTimeout(timer)
  if (!disposed) timer = setTimeout(check, HOUR)
}
async function check() {
  if (disposed || dialog.value?.open || busy.value) return
  const request = ++generation
  try {
    const result = await api.trashReminder()
    if (request === generation) report.value = result
  } catch (err) {
    if (request === generation) report.value = null
    console.warn('[回收站] 提醒检查失败', err)
  } finally {
    lastCheck = Date.now()
    if (request === generation) schedule()
  }
}
function onFocus() {
  if (Date.now() - lastCheck >= HOUR || (report.value?.snoozeUntil > lastCheck && Date.now() >= report.value.snoozeUntil)) check()
}
async function refresh() {
  const result = await api.trashReminder({ details: true })
  report.value = result
  if (!filtered.value.length) mode.value = 'all'
  page.value = Math.max(0, Math.min(page.value, Math.ceil(filtered.value.length / perPage) - 1))
}
async function open(suggested = false) {
  if (dialog.value.open) return
  generation++
  clearTimeout(timer)
  mode.value = suggested ? 'recommended' : 'all'
  page.value = 0
  problem.value = notice.value = ''
  confirm.value = null
  busy.value = true
  dialog.value.showModal()
  try { await refresh() }
  catch (err) { report.value = null; problem.value = toUserMessage(err) }
  finally { busy.value = false }
}
function close() {
  if (busy.value) return
  dialog.value.close()
  if (report.value) {
    const { items: _, ...summary } = report.value
    report.value = summary
  }
  schedule()
}
async function act(action, id) {
  if (busy.value) return
  busy.value = true
  problem.value = notice.value = ''
  try {
    if (action === 'restore') {
      await api.restoreOriginal({ id })
      notice.value = '原件已恢复到原素材目录。'
    } else if (action === 'erase') {
      const { ids, group } = confirm.value
      const count = await api.eraseAssets({ ids: [...ids], expiredOnly: group !== 'single', recommendedOnly: group === 'recommended' })
      notice.value = '已永久删除 ' + count + ' 份回收站副本。'
    } else {
      await api.configureTrashReminder(action)
    }
    if (notice.value) trashNav.change = { action, message: notice.value }
  } catch (err) { problem.value = toUserMessage(err) }
  finally {
    confirm.value = null
    try { await refresh() }
    catch (err) { report.value = null; problem.value = toUserMessage(err) }
    busy.value = false
  }
}
function ask(items, group) {
  confirm.value = { ids: items.map(item => item.id), group,
    label: items.length === 1 ? (items[0].name || items[0].hash.slice(0, 10)) : items.length + ' 份副本',
    bytes: items.reduce((sum, item) => sum + item.bytes, 0) }
}
watch(() => trashNav.request, () => open())
watch(mode, () => { page.value = 0 })
onMounted(() => {
  timer = setTimeout(check, 1200)
  window.addEventListener('focus', onFocus)
})
onBeforeUnmount(() => {
  disposed = true
  generation++
  clearTimeout(timer)
  window.removeEventListener('focus', onFocus)
})
</script>

<template>
  <button v-if="report?.notify" class="reminder" data-testid="trash-reminder" title="核对原件或推迟 7 天，程序不会自动删除" @click="open(true)">
    回收站 · 建议清理 {{ report.count }} 份 · {{ formatBytes(report.bytes) }}
  </button>
  <WorkflowDialog ref="dialog" class="asset-purge trash-center" title="原件回收站" icon="trash"
    :width="690" manual :locked="busy" @close="confirm ? (confirm = null) : close()">
    <p>恢复后，原件和素材信息会回到原目录。永久删除需要手动确认。</p>
    <p v-if="problem" role="alert">{{ problem }}</p>
    <p v-if="notice" role="status">{{ notice }}</p>
    <p v-if="busy" role="status">正在核对回收站…</p>
    <template v-if="report?.items">
      <section class="preferences">
        <div class="row">
          <label><input type="checkbox" data-testid="trash-auto" :checked="report.enabled" :disabled="busy || !!confirm"
            @change="act($event.target.checked ? 'enable' : 'disable')"> 智能清理提醒</label>
          <button v-if="report.enabled && snoozed" class="btn btn-mini" :disabled="busy || !!confirm" @click="act('enable')">恢复提醒</button>
          <button v-else-if="report.enabled && report.count" class="btn btn-mini" data-testid="trash-snooze" :disabled="busy || !!confirm" @click="act('snooze')">7 天后提醒</button>
        </div>
        <p v-if="report.unavailable">使用记录读取失败，已暂停智能建议。仍可手动核对副本。</p>
        <p v-else-if="!report.enabled">提醒已关闭，暂停记录新的素材使用时间。仍可手动整理。</p>
        <p v-else-if="snoozed">已推迟至 {{ date(report.snoozeUntil) }}，届时会重新核对素材。</p>
        <p v-else>从移入回收站和最近使用两者中较晚的日期算起，按复用间隔的 1.5 倍估算，保留 30 至 90 天后提醒。记录不足时参考整体使用频率，缺少历史时按 30 天。</p>
      </section>
      <div class="row toolbar">
        <select v-model="mode" aria-label="筛选回收站" :disabled="busy || !!confirm">
          <option value="all">全部副本 · {{ items.length }}</option>
          <option value="recommended">建议清理 · {{ recommended.length }}</option>
          <option value="expired">已满 30 天 · {{ eligible.length }}</option>
        </select>
        <button v-if="mode === 'expired' && eligible.length" class="btn btn-mini danger" :disabled="busy || !!confirm" @click="ask(eligible, 'expired')">清除满 30 天的副本</button>
        <button v-else-if="recommended.length" class="btn btn-mini danger" :disabled="busy || !!confirm" @click="ask(recommended, 'recommended')">仅清除建议项 · {{ formatBytes(report.bytes) }}</button>
      </div>
      <section v-if="confirm" class="confirm" role="alert">
        <b>永久删除 {{ confirm.label }}（{{ formatBytes(confirm.bytes) }}）？</b>
        <p>{{ confirm.group === 'expired' ? '包含可能仍在建议保留期内的副本。' : '' }}删除后无法找回。</p>
        <div class="row">
          <button class="btn btn-mini" :disabled="busy" @click="confirm = null">取消</button>
          <button class="btn btn-mini danger" :disabled="busy" @click="act('erase')">确认永久删除</button>
        </div>
      </section>
      <div class="entries">
        <p v-if="!filtered.length">当前没有符合条件的副本。</p>
        <article v-for="item in visible" :key="item.id">
          <span v-if="item.invalid">记录异常，已保留 {{ item.id.slice(0, 8) }}</span>
          <template v-else>
            <div>
              <strong>{{ item.name || item.hash.slice(0, 10) }}</strong> · {{ formatBytes(item.bytes) }}
              <p>{{ item.hash.slice(0, 10) }}… · {{ date(item.at) }} 移入<span v-if="item.lastUsedAt"> · {{ date(item.lastUsedAt) }} 最近使用</span></p>
              <p v-if="!report.unavailable">
                <b v-if="item.recommended">建议清理</b><span v-else>建议保留至 {{ date(item.dueAt) }}</span>
                · {{ item.basis === 'asset' ? '素材复用' : item.basis === 'workspace' ? '整体使用' : '默认' }}{{ item.interval ? '间隔约 ' + item.interval + ' 天' : ' 30 天' }}
              </p>
            </div>
            <button class="btn btn-mini" :disabled="busy || !!confirm" @click="act('restore', item.id)">恢复</button>
            <button class="btn btn-mini danger" :disabled="busy || !!confirm" @click="ask([item], 'single')">永久删除</button>
          </template>
        </article>
      </div>
      <div v-if="filtered.length > perPage" class="row">
        <button class="btn btn-mini" :disabled="!page || !!confirm" @click="page--">上一页</button>
        {{ page + 1 }} / {{ Math.ceil(filtered.length / perPage) }}
        <button class="btn btn-mini" :disabled="(page+1)*perPage >= filtered.length || !!confirm" @click="page++">下一页</button>
      </div>
    </template>
  </WorkflowDialog>
</template>

<style scoped>
.reminder { flex:none; background:var(--cinnabar-soft); border:1px solid var(--cinnabar); color:var(--accent-ink); font-size:12px; padding:4px 10px; border-radius:6px; cursor:pointer }
p { margin:5px 0 0; font-size:12px }
.row,article { display:flex; align-items:center; gap:10px; justify-content:space-between }
.preferences,.confirm { padding:12px 14px; margin-top:14px; background:var(--paper); border-radius:10px }
label { font-weight:600; display:flex; align-items:center; gap:6px; cursor:pointer }
.toolbar { margin:14px 0 6px }
.entries { max-height:42vh; overflow:auto }
article { border-top:1px solid var(--line); padding:12px 0 }
article>div { flex:1; overflow-wrap:anywhere }
.confirm { overflow-wrap:anywhere; margin:8px 0; border:1px solid var(--warn-line) }
.confirm .row { justify-content:flex-end }
.danger,[role=alert] { color:var(--danger) }
b { color:var(--accent-ink) }
</style>
