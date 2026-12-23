<script setup>
import { computed, ref, shallowRef, watch } from 'vue'
import WorkflowDialog from './WorkflowDialog.vue'
import { suggestFieldMappings, applyFieldMappings } from '../lib/field-mapping.cjs'
import { toUserMessage } from '../../electron/user-error.cjs'

const props = defineProps({
  template: { type: Object, required: true },
  dataset: { type: Object, required: true },
  confirmLabel: { type: String, default: '套用到画布' },
  busy: Boolean,
  error: String,
})
const emit = defineEmits(['close', 'confirm', 'activated'])
const columns = shallowRef([])
const sample = shallowRef(null)
const rows = ref([])
const reading = ref(false)
const enabling = ref(false)
const issue = ref('')
const locked = computed(() => props.busy || enabling.value)
const byKey = computed(() => new Map(columns.value.map(c => [c.key, c])))
const disabledColumns = computed(() => {
  const keys = new Set(rows.value.filter(row => row.printable && row.target).map(row => row.target))
  return columns.value.filter(c => keys.has(c.key) && !c.printOn)
})
const duplicates = computed(() => {
  const keys = rows.value.map(row => row.target).filter(Boolean)
  return new Set(keys.filter((key, i) => keys.indexOf(key) !== i))
})
const pending = computed(() => rows.value.filter(row => !row.target).length)
const ready = computed(() => !reading.value && !locked.value && rows.value.length &&
  !pending.value && !duplicates.value.size && !disabledColumns.value.length)

watch([() => props.dataset.id, () => props.template], async ([id], _, onCleanup) => {
  let current = true
  onCleanup(() => { current = false })
  reading.value = true
  issue.value = ''
  rows.value = []
  columns.value = []
  sample.value = null
  try {
    const result = await window.printpress.fieldCatalog(id, true)
    if (!current) return
    columns.value = result.fields
    sample.value = result.sample
    rows.value = suggestFieldMappings(props.template, result.fields)
  } catch (error) {
    if (current) issue.value = toUserMessage(error)
  } finally { if (current) reading.value = false }
}, { immediate: true })

function example(key) {
  const row = sample.value?.row
  return row && Object.hasOwn(row, key) ? String(row[key] ?? '').trim() : ''
}

// 开印是独立且明确的名单操作；只写入用户选中的列，关闭对照窗不撤销。
async function enableSelected() {
  if (locked.value || !disabledColumns.value.length) return
  const id = props.dataset.id
  const enabled = new Set()
  enabling.value = true
  issue.value = ''
  try {
    for (const column of disabledColumns.value) {
      await window.printpress.setColumnPrint(id, column.key, true)
      enabled.add(column.key)
    }
  } catch (error) {
    issue.value = (enabled.size ? `已开启 ${enabled.size} 列，其余列未完成。` : '') + toUserMessage(error)
  } finally {
    if (props.dataset.id === id && enabled.size) {
      columns.value = columns.value.map(c => enabled.has(c.key) ? { ...c, printOn: true } : c)
      emit('activated', { datasetId: id, printCols: columns.value.filter(c => c.printOn).length })
    }
    enabling.value = false
  }
}

function confirm() {
  if (!ready.value) return
  issue.value = ''
  try {
    const mapping = new Map(rows.value.map(row => [row.key, row.target]))
    emit('confirm', applyFieldMappings(props.template, props.dataset.id, columns.value, mapping))
  } catch (error) { issue.value = toUserMessage(error) }
}
</script>

<template>
  <WorkflowDialog title="核对模板字段" icon="table" :width="700" :locked="locked" @close="emit('close')">
    <div data-testid="field-mapping">
      <p>把「{{ template.name }}」套用到「{{ dataset.name }}」。请核对列名和示例值，按需修改建议。</p>
      <p v-if="reading" role="status">正在读取名单…</p>
      <template v-else-if="rows.length">
        <div class="mapping-list">
          <div class="mapping-row heading">
            <span>模板字段</span><span>名单列</span>
            <span>示例{{ sample ? ' · 第 ' + (sample.index + 1) + ' 条' : '' }}</span>
          </div>
          <div v-for="row in rows" :key="row.key" class="mapping-row">
            <span>
              <b>{{ row.label }}</b>
              <small v-if="row.label !== row.key">{{ row.key }}</small>
              <small v-if="!row.printable">仅用于显示条件</small>
            </span>
            <div>
              <select v-model="row.target" :aria-label="row.label + '对应的名单列'" :data-source="row.key"
                :disabled="locked" @change="row.reason = 'manual'; issue = ''">
                <option value="">{{ row.reason === 'ambiguous' ? '有多个匹配，请选择' : '请选择名单列' }}</option>
                <option v-for="(col, index) in columns" :key="col.key" :value="col.key">
                  {{ index + 1 }} · {{ col.alias || col.key }}{{ row.printable && !col.printOn ? '（未开印）' : '' }}
                </option>
              </select>
              <small v-if="duplicates.has(row.target)" class="warning">与其他字段重复，请换一列</small>
              <small v-else-if="row.reason === 'synonym'" class="suggestion">按相近列名推荐</small>
            </div>
            <span v-if="!row.target" class="empty">待选择</span>
            <span v-else-if="!example(row.target)" class="warning">
              {{ byKey.get(row.target)?.fillRate === 0 ? '整列为空' : '此条为空' }}
            </span>
            <span v-else class="sample" :title="example(row.target)">{{ example(row.target) }}</span>
          </div>
        </div>
        <div v-if="disabledColumns.length" class="activate">
          <div>
            所选列中有 {{ disabledColumns.length }} 列未开启「印」。
            <small>开启后会保存在名单中，取消对照也会保留。可在「数据」页列头关闭。</small>
          </div>
          <button type="button" data-testid="enable-mapping-columns" :disabled="locked || !!duplicates.size"
            @click="enableSelected">{{ enabling ? '正在开启…' : '开启所选列的「印」' }}</button>
        </div>
        <p v-if="template.origin === 'builtin'" class="note">内置原件保持不变。核对后可另存为常用模板。</p>
      </template>
      <p v-if="issue || error" role="alert">{{ issue || error }}</p>
      <footer>
        <span v-if="pending" role="status">还有 {{ pending }} 个字段待选择</span>
        <button type="button" class="btn-ghost" data-testid="cancel-field-mapping"
          :disabled="locked" @click="emit('close')">取消</button>
        <button type="button" class="btn-primary" data-testid="confirm-field-mapping"
          :disabled="!ready" @click="confirm">{{ confirmLabel }}</button>
      </footer>
    </div>
  </WorkflowDialog>
</template>

<style scoped>
.mapping-list { max-height: 45vh; overflow: auto; border: 1px solid var(--line); border-radius: 10px; }
.mapping-row { display: grid; grid-template-columns: 1fr 2fr 1.45fr; gap: 14px; padding: 10px 14px; align-items: center; }
.mapping-row + .mapping-row { border-top: 1px solid var(--line); }
.mapping-row > * { min-width: 0; overflow-wrap: anywhere; }
.heading { position: sticky; top: 0; background: var(--paper); color: var(--ink-2); font-size: 12px; }
select { width: 100%; }
small { display: block; font-size: 12px; margin-top: 4px; color: var(--ink-2); }
.suggestion { color: var(--accent-ink); }
.empty, footer > span { color: var(--ink-2); }
.warning { color: var(--danger); }
.sample { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.activate { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 12px;
  padding: 12px; background: var(--warn-soft); border-radius: 8px; line-height: 1.5; }
.note { font-size: 12px; }
footer > span { margin-right: auto; }
</style>
