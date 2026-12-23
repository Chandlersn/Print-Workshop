<script setup>
/**
 * 数据页：导入入口 → 数据集列表 → 预览确认（字段清单 + 前若干行）。
 * 入口宽松：导入零校验；字段只做填充率/类型透明提示。
 */
import { ref, computed, watch, nextTick, onMounted, onBeforeUnmount } from 'vue'
import { cellNav, ackCell } from '../lib/cell-nav.js'
import { activeDataset, displayedDatasetId, rememberDataset } from '../lib/active-dataset.js'
import {
  sanitizeHidden, hiddenKeysOf, withHidden, visibleColumnsOf, canHideMore, pruneHidden,
} from '../lib/column-visibility.cjs'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import MergeDialog from '../components/MergeDialog.vue'
import CodeGeneratorDialog from '../components/CodeGeneratorDialog.vue'
import { toUserMessage } from '../../electron/user-error.cjs'
import FeedbackNotice from '../components/FeedbackNotice.vue'
import { describeOutput } from '../../electron/output-status.cjs'

const emit = defineEmits(['return-to-print', 'scene-imported'])
const datasets = ref([])
const activeId = ref(activeDataset.value)
const detail = ref(null)
watch(detail, ds => { displayedDatasetId.value = ds?.id || '' }, { immediate: true })
const importing = ref(false)
const errorMsg = ref('')
const editingKey = ref('')
const editingAlias = ref('')

// 数据表格编辑：导入后允许直接修数（局部小问题 / 补足打印校验空值）
// 分页只影响显示，行号始终用全量 0 基索引，编辑直写数据层
const PAGE_SIZE = 50
const page = ref(0)
const gridBusy = ref(false)
const editingCell = ref(null) // { rowIndex, key }
const editingValue = ref('')
let pendingCellSave = null
const cellSaveError = ref('')
const vCellFocus = {
  mounted(input) {
    // 写入失败后输入框会重新挂载。只在焦点空闲时归还，保留表格滚动位置。
    if (document.activeElement === document.body) input.focus({ preventScroll:true })
  },
}
let datasetLoadSeq = 0
const returnToPrintAvailable = ref(false)

async function prepareLeave() {
  if (pendingCellSave && !(await pendingCellSave)) return false
  if (editingCell.value && !(await commitEdit())) return false
  return true
}
async function returnToPrint() {
  if (!(await prepareLeave())) return
  returnToPrintAvailable.value = false
  emit('return-to-print')
}

const mergeOpen = ref(false)
async function beginMerge() {
  if (await prepareLeave()) mergeOpen.value = true
}
async function merged(result) {
  mergeOpen.value = false
  await refreshList(result.datasetId)
}
const codeOpen = ref(false)
const codeResult = ref(null)
async function openCodeGenerator() {
  if (pendingCellSave && !(await pendingCellSave)) return
  if (editingCell.value && !(await commitEdit())) return
  codeOpen.value = true
}
async function onCodesApplied(result) {
  codeOpen.value = false
  codeResult.value = result
  try {
    await refreshList(result.datasetId)
    if (activeId.value === result.datasetId && detail.value) {
      if (hiddenSet.value.has(result.key)) applyHidden([...hiddenSet.value].filter(key => key !== result.key))
      page.value = Math.floor(result.firstRow / PAGE_SIZE)
      await nextTick()
      const header = [...document.querySelectorAll('.edit-grid th[data-col-key]')].find(el => el.dataset.colKey === result.key)
      header?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  } catch (err) { errorMsg.value = extractError(err) }
}

const pageCount = computed(() => (detail.value ? Math.max(1, Math.ceil(detail.value.rows.length / PAGE_SIZE)) : 1))
const pageStart = computed(() => page.value * PAGE_SIZE)
const pagedRows = computed(() =>
  detail.value ? detail.value.rows.slice(pageStart.value, pageStart.value + PAGE_SIZE) : [])

/**
 * 详情头部的「来源 / 导入时间」——**必须容忍整块缺失的 `source`**。
 *
 * `source` 是导入时写进记录的元数据，**旧数据可能整块没有**（侧栏批次分组早就按
 * `ds.source || {}` 兜底了，见 batchKeyOf）。早先模板里直接写 `detail.source.type`，
 * 一旦选中这类旧记录，整个详情区渲染抛错、右侧变空白——这不是「少显示一行字」，
 * 是整页打不开，而且只在老数据上复现。同理 `lastPrintedAt` 也可能是空串。
 */
const detailSource = computed(() => detail.value?.source || {})
const detailSourceText = computed(() => {
  const source = detailSource.value
  const importedAt = typeof source.importedAt === 'string' ? source.importedAt.slice(0, 10) : ''
  const kind = typeof source.type === 'string' && source.type ? source.type.toUpperCase() : ''
  if (!kind && !importedAt) return '来源未知（旧版本导入）'
  if (!kind) return `导入于 ${importedAt}`
  return importedAt ? `${kind} · 导入于 ${importedAt}` : kind
})
const outputHistory = ref(new Map())
const historyUnavailable = ref(false)
const outputById = computed(() => new Map(datasets.value.map(ds => [
  ds.id, describeOutput(ds, outputHistory.value.get(ds.id)),
])))
const detailOutput = computed(() => outputById.value.get(detail.value?.id))

// 拖拽导入（dragenter/dragleave 计数防抖，子元素进出不会误熄遮罩）
const dragDepth = ref(0)

// 工作表选择弹窗状态
const sheetPicker = ref(null) // { filePath, fileName, sheets }
const sheetItems = ref([]) // [{ name, dataRows, colCount, headerRow, headerPreview, checked, headerInput }]
const sheetSearch = ref('')
const importMode = ref('split')
const sheetBusy = ref(false)
const pickerError = ref('')
const IMPORT_EXTS = ['.xlsx', '.xls', '.csv', '.txt']
/** 扩展名口径的唯一来源：文案与拖放高亮都从这里拼，避免三处各写一份而漂移 */
const IMPORT_EXTS_TEXT = IMPORT_EXTS.join(' / ')

// 数据集列表检索（一次导入上百个分表后的通用需求）
const dsSearch = ref('')
const printStatus = ref('all')
const PRINT_STATUS_OPTIONS = [
  { value: 'all', label: '全部' },
  { value: 'printed', label: '有全量记录' },
  { value: 'unprinted', label: '无全量记录' },
]

// ---- 导入会话（批次）：一次导入 = 一个管理单元，可整批切换与删除 ----
// 同一次导入（split 出 N 个工作簿）共享 source.batchId；旧数据没有 batchId，
// 按「文件名+导入时间」回退分组（importSheets 的 sourceMeta 一次生成，同批必同值）。
const activeBatchKey = ref('')

function batchKeyOf(ds) {
  const src = ds.source || {}
  if (src.batchId) return src.batchId
  const file = src.fileName || ''
  const at = src.importedAt || ''
  // 旧数据无 batchId：按「文件名+导入时间」回退分组（同次导入必同值）；
  // 两者皆空才退到 id，避免不同孤儿数据集被错误合并
  if (file || at) return `${file}|${at}`
  return ds.id
}

const batches = computed(() => {
  const map = new Map()
  for (const d of datasets.value) {
    const key = batchKeyOf(d)
    if (!map.has(key)) {
      const src = d.source || {}
      map.set(key, {
        key,
        fileName: src.fileName || d.name,
        importedAt: src.importedAt || '',
        count: 0,
        ids: [],
      })
    }
    const b = map.get(key)
    b.count += 1
    b.ids.push(d.id)
  }
  // 新导入的批次排前面：进数据页第一眼是最近的工作
  return [...map.values()].sort((a, b) => String(b.importedAt).localeCompare(String(a.importedAt)))
})

// 当前批次三级回退：显式选择 → 当前数据集所在批次 → 最新批次。
// 保证下拉、侧栏、详情三者任何时刻指向一致，不出现「空批次死路」。
const activeBatch = computed(() => {
  const list = batches.value
  if (!list.length) return null
  return list.find((b) => b.key === activeBatchKey.value)
    || list.find((b) => b.ids.includes(activeId.value))
    || list[0]
})

// 表格字号（阅读体验用户自调，像手机系统字体档位）：选择持久化，data-size 驱动样式
const SIZE_OPTIONS = [
  { value: 's', label: '小' },
  { value: 'm', label: '标准' },
  { value: 'l', label: '大' },
  { value: 'xl', label: '特大' },
]
const tableSize = ref('m')

// 列显隐：{ [数据集 id]: [列 key, ...] }，与字号同住在 display-settings 里
// （不新开存储键：store 通道是白名单制，且断言钉着「前端只用到两个键」）
const hiddenColumns = ref({})

// 读到落盘值之前不许写：镜像此刻还是空的，一写就把用户存着的隐藏状态整个盖掉
let prefsLoaded = false

/**
 * 偏好存盘：把**内存镜像整体**写下去，不做「读-改-写」。
 * 读-改-写在两次快速操作下会交错（先点字号、再隐藏列，后写的把前一次丢掉）；
 * 镜像里只有本组件拥有的两个字段，整写不会误伤别的键。
 *
 * 两处必须小心：
 *  1. 传下去的得是**纯对象**——ref 里装的是 Vue 响应式 Proxy，而 IPC 传参走结构化克隆，
 *     Proxy 克隆不了（"An object could not be cloned."）。同一个坑 TemplateView
 *     存模板时踩过，那边也是 JSON.parse(JSON.stringify(...)) 过的。
 *  2. 整个调用要兜住：saveData 是**同步**抛这个错的，而 Vue 会吞掉事件处理里的异常——
 *     于是表现成「状态改了、盘上没写」，还连带让同一次操作后面的语句跑不到
 *     （隐藏列之后菜单关不上就是这个原因）。宁可静默丢一次偏好，也不能破坏交互。
 */
function persistDisplay() {
  if (!prefsLoaded) return Promise.resolve()
  try {
    const payload = JSON.parse(JSON.stringify({
      tableSize: tableSize.value,
      hiddenColumns: hiddenColumns.value,
    }))
    return window.printpress.saveData('display-settings', payload).catch(() => { /* 偏好存不下不阻塞交互 */ })
  } catch {
    return Promise.resolve()
  }
}

async function loadDisplayPrefs() {
  try {
    const saved = await window.printpress.loadData('display-settings')
    if (saved && SIZE_OPTIONS.some((o) => o.value === saved.tableSize)) {
      tableSize.value = saved.tableSize
    }
    hiddenColumns.value = sanitizeHidden(saved && saved.hiddenColumns)
    prefsLoaded = true // 只有读成功才开闸；读失败宁可不存，也不拿空镜像覆盖用户数据
  } catch { /* 读取失败用默认档，不打扰 */ }
}

/**
 * 读取在 setup 阶段就发起，不等 onMounted。
 *
 * 为什么：补录跳转靠 `watch(cellNav.req, { immediate: true })`，它在 setup 阶段就跑，
 * 要读隐藏状态来判断「目标列是不是被藏了」。等 onMounted 再读就晚了——跳转回来时
 * 读到的还是空 map，于是「自动展开隐藏列」失效，用户从打印中心跳过来只看到一片空白。
 * 这个竞态是真机 e2e 抓到的（程序化断言看不出来）。
 * 顺带也挡住了反向覆盖：读盘晚于写盘时，会把刚写下去的隐藏状态用旧值盖回来。
 */
const prefsReady = loadDisplayPrefs()

function setSize(v) {
  tableSize.value = v
  persistDisplay()
}

const activeSummary = computed(() => datasets.value.find((d) => d.id === activeId.value) || null)
const columns = computed(() => (detail.value ? detail.value.columns : []))

// 列显隐的派生状态：三者都由「当前列 + 隐藏集」算出，所以挨着 columns 放
// hiddenSet 只收当前数据集**真实存在**的 key——换过文件后盘上的旧 key 不算数，
// 否则会出现「已隐藏 1 列」却看不见藏了谁
const hiddenSet = computed(() => hiddenKeysOf(hiddenColumns.value, activeId.value, columns.value))
const visibleColumns = computed(() => visibleColumnsOf(columns.value, hiddenSet.value))
const hiddenCount = computed(() => hiddenSet.value.size)
const canHideMoreCols = computed(() => canHideMore(columns.value, hiddenSet.value))
const filteredSheets = computed(() => {
  const kw = sheetSearch.value.trim().toLowerCase()
  if (!kw) return sheetItems.value
  return sheetItems.value.filter((s) => s.name.toLowerCase().includes(kw))
})
const checkedCount = computed(() => sheetItems.value.filter((s) => s.checked).length)
const searchedDatasets = computed(() => {
  if (!activeBatch.value) return []
  const inBatch = new Set(activeBatch.value.ids)
  const kw = dsSearch.value.trim().toLowerCase()
  return datasets.value.filter(
    (d) => inBatch.has(d.id) && (!kw || d.name.toLowerCase().includes(kw))
  )
})
const printStatusCounts = computed(() => ({
  all: searchedDatasets.value.length,
  printed: searchedDatasets.value.filter(d => outputById.value.get(d.id).fullCount > 0).length,
  unprinted: searchedDatasets.value.filter(d => !outputById.value.get(d.id).fullCount).length,
}))
const shownDatasets = computed(() => {
  const list = searchedDatasets.value.filter(d => printStatus.value === 'all'
    || (printStatus.value === 'printed') === Boolean(outputById.value.get(d.id).fullCount))
  // 置顶分三档：已配图（列头「配图」开关，照片库自动跟随，最优先）→ 已激活打印字段的
  // （组内按激活数降序）→ 其余保持导入顺序。点配图/点印时产生可见的位置变化，
  // 未触发的档位顺序不变——与模板页数据集下拉（TemplateView）同一套规则
  const photo = list.filter((d) => !!d.photoMatchColumn)
  const ready = list.filter((d) => !d.photoMatchColumn && d.printCols > 0).sort((a, b) => b.printCols - a.printCols)
  const rest = list.filter((d) => !d.photoMatchColumn && !(d.printCols > 0))
  return [...photo, ...ready, ...rest]
})

// 筛选后详情跟随可见名单，避免左侧已隐藏的名单仍可被右侧编辑、删除。
watch(shownDatasets, (list) => {
  if (!datasets.value.length || list.some(d => d.id === activeId.value)) return
  if (list.length) selectDataset(list[0].id)
  else {
    activeId.value = ''
    detail.value = null
    closeMenus()
  }
})

/**
 * 曾经这里自己写了一份「剥 Electron IPC 壳」的正则，`TemplateView.vue` 里还有一模一样的一份，
 * 而别的页面一份都没有 ⇒ 同一条错误在有的页面干净、在有的页面是英文。
 * 现在只留 `electron/user-error.cjs` 一份实现（I-48），本函数退化成别名，调用点不动。
 */
function extractError(err) { return toUserMessage(err) }

async function refreshList(preferId) {
  if (preferId) {
    printStatus.value = 'all'
    dsSearch.value = ''
  }
  datasets.value = await window.printpress.listDatasets()
  pruneStaleHidden()
  const preferred = preferId && datasets.value.find(d => d.id === preferId)
  if (preferred) activeBatchKey.value = batchKeyOf(preferred)
  const target = shownDatasets.value.some(d => d.id === (preferId || activeId.value))
    ? (preferId || activeId.value) : shownDatasets.value[0]?.id
  if (target) {
    await selectDataset(target)
  } else {
    activeId.value = ''
    detail.value = null
    if (activeDataset.value === target) rememberDataset('')
  }
}

/** 清掉已删数据集留下的隐藏记录：长期用下来这个 map 只增不减（列表为空时不动手） */
function pruneStaleHidden() {
  const next = pruneHidden(hiddenColumns.value, datasets.value.map((d) => d.id))
  const before = Object.keys(hiddenColumns.value)
  const after = Object.keys(next)
  if (before.length === after.length && before.every((k) => after.includes(k))) return
  hiddenColumns.value = next
  persistDisplay()
}

async function selectDataset(id) {
  if (id !== activeId.value) {
    if (pendingCellSave && !(await pendingCellSave)) return
    if (editingCell.value && !(await commitEdit())) return
  }
  const changed = id !== activeId.value
  const seq = ++datasetLoadSeq
  if (changed) returnToPrintAvailable.value = false
  const summary = datasets.value.find(d => d.id === id)
  if (summary) activeBatchKey.value = batchKeyOf(summary)
  activeId.value = id
  rememberDataset(id)
  detail.value = null
  closeMenus() // 菜单里记的是上一个数据集的列，留着会误操作
  // 页码必须归零：切到行数更少的数据集时，旧的 page 会让 pagedRows 直接算成空，
  // 而分页器只在 pageCount > 1 时渲染——表格空白、分页器也没了，成死路。
  // removeRow / appendRow 都会重置，唯独切换数据集这条路径漏了。
  if (changed) page.value = 0
  try {
    const result = await window.printpress.getDataset(id)
    if (activeId.value === id && seq === datasetLoadSeq) {
      detail.value = result
      page.value = Math.min(page.value, Math.max(0, Math.ceil(result.rows.length / PAGE_SIZE) - 1))
      return true
    }
  } catch (err) {
    if (seq === datasetLoadSeq) errorMsg.value = extractError(err)
  }
}

function startImport() { return startImportForScene('') }
async function startImportForScene(templateId) {
  errorMsg.value = ''
  try {
    const result = await window.printpress.importDatasetDialog()
    if (result.canceled) return
    await importFromPath(result.filePath, templateId)
  } catch (err) {
    errorMsg.value = extractError(err)
  }
}

// ---- 拖拽导入 ----
function onDragEnter(e) {
  if (![...(e.dataTransfer?.types || [])].includes('Files')) return
  dragDepth.value++
}

function onDragLeave() {
  dragDepth.value = Math.max(0, dragDepth.value - 1)
}

function onDrop(e) {
  dragDepth.value = 0
  const file = [...(e.dataTransfer?.files || [])].find((f) => f.path)
  if (!file) return
  importFromPath(file.path) // Electron 渲染进程 File.path（v28 可用）
}

// ---- 导入主流程：检视 →（Excel 多表）工作表选择 → 导入 ----
async function finishImport(id, templateId) {
  await refreshList(id)
  if (templateId && detail.value?.id === id) emit('scene-imported', { templateId, datasetId:id })
}
async function importFromPath(filePath, templateId = '') {
  importing.value = true
  errorMsg.value = ''
  try {
    const r = await window.printpress.inspectFile(filePath)
    if (r.kind === 'csv') {
      await finishImport(r.datasets[0].id, templateId)
    } else if (r.sheets.length === 1) {
      // 单表快速路径：按检测结果直接导入（不打扰用户）
      const res = await window.printpress.importSheets({
        filePath: r.filePath, mode: 'split',
        selections: [{ name: r.sheets[0].name, headerRow: r.sheets[0].headerRow }],
      })
      await finishImport(res[0].id, templateId)
    } else {
      openSheetPicker({ ...r, templateId })
    }
  } catch (err) {
    errorMsg.value = extractError(err)
  } finally {
    importing.value = false
  }
}

function openSheetPicker(r) {
  sheetItems.value = r.sheets.map((s) => ({
    ...s,
    checked: s.dataRows > 0, // 没有数据行的表默认不勾（入口宽松，可手动勾选）
    headerInput: s.headerRow >= 0 ? s.headerRow : -1, // -1 = 自动
  }))
  sheetPicker.value = r
  sheetSearch.value = ''
  pickerError.value = ''
}

function closeSheetPicker() {
  sheetPicker.value = null
  sheetItems.value = []
}

// ---- 导入进度（主进程分阶段推送，消解大文件导入的等待焦虑） ----
const importProgress = ref(null) // { pct, label }
let unbindImportProgress = null

async function confirmImport() {
  const picked = sheetItems.value.filter((s) => s.checked)
  if (!picked.length) {
    pickerError.value = '请至少勾选一个工作表'
    return
  }
  sheetBusy.value = true
  pickerError.value = ''
  importProgress.value = { pct: 0, label: '准备导入…' }
  try {
    const res = await window.printpress.importSheets({
      filePath: sheetPicker.value.filePath,
      mode: importMode.value,
      selections: picked.map((s) => ({ name: s.name, headerRow: s.headerInput })),
    })
    const templateId = sheetPicker.value.templateId
    closeSheetPicker()
    await finishImport(res[0].id, templateId)
  } catch (err) {
    pickerError.value = extractError(err)
  } finally {
    sheetBusy.value = false
    importProgress.value = null
  }
}

// ---- 危险操作确认（应用内统一弹窗，替代原生 confirm） ----
const pendingConfirm = ref(null)

function onConfirmConfirmed() {
  const c = pendingConfirm.value
  pendingConfirm.value = null
  if (c) c.action()
}

/**
 * 删除当前导入会话的全部工作簿（整批）。
 * 单个数据集的批次显示为「删除数据集」，多个时一键删整批——
 * 删除范围跟随顶部批次下拉，所见即所删。
 */
function removeActiveBatch() {
  const b = activeBatch.value
  if (!b) return
  const single = datasets.value.find((d) => d.id === activeId.value)
  const label = b.count > 1
    ? `「${b.fileName}」导入的全部 ${b.count} 个工作簿`
    : `数据集「${single ? single.name : b.fileName}」`
  pendingConfirm.value = {
    message: `确定删除${label}？\n该操作不可恢复。`,
    action: async () => {
      try {
        await window.printpress.deleteBatch(b.ids)
        await refreshList()
      } catch (err) {
        errorMsg.value = extractError(err)
      }
    },
  }
}

function beginRename(col) {
  editingKey.value = col.key
  editingAlias.value = col.alias
}

// ---- 数据表格编辑 ----
async function beginEdit(rowIndex, key) {
  const source = detail.value
  if (pendingCellSave && !(await pendingCellSave)) return
  if (!source || detail.value !== source) return
  if (editingCell.value && !(await commitEdit())) return
  if (detail.value !== source) return
  editingCell.value = { rowIndex, key }
  editingValue.value = String(source.rows[rowIndex]?.[key] ?? '')
}

function cancelEdit() {
  editingCell.value = null
  editingValue.value = ''
  cellSaveError.value = ''
}

async function commitEdit() {
  if (pendingCellSave) {
    if (!(await pendingCellSave)) return false
    return commitEdit()
  }
  const cell = editingCell.value
  if (!cell || !detail.value) return true
  const source = detail.value, id = source.id
  const value = editingValue.value
  const original = detail.value.rows[cell.rowIndex]?.[cell.key]
  editingCell.value = null
  cellSaveError.value = ''
  if (String(original ?? '') === value) return true // 未变化不写盘
  gridBusy.value = true
  const task = (async () => {
    try {
      const saved = await window.printpress.updateCell(id, cell.rowIndex, cell.key, value)
      if (activeId.value === id && detail.value === source) {
        source.rows[saved.rowIndex] = { ...source.rows[saved.rowIndex], [saved.key]: saved.value }
        const col = source.columns.find(item => item.key === saved.key)
        const { type, filled, avgLen } = saved.column
        Object.assign(col, { type, filled, avgLen })
      }
      return true
    } catch (err) {
      cellSaveError.value = extractError(err)
      if (activeId.value === id && !editingCell.value) { editingCell.value = cell; editingValue.value = value }
      return false
    }
  })()
  pendingCellSave = task
  try { return await task } finally { if (pendingCellSave === task) { pendingCellSave = null; gridBusy.value = false } }
}

async function removeRow(rowIndex) {
  if (!detail.value) return
  pendingConfirm.value = {
    message: `删除第 ${rowIndex + 1} 行数据？\n该操作不可恢复。`,
    action: async () => {
      gridBusy.value = true
      try {
        await window.printpress.deleteRow(detail.value.id, rowIndex)
        await selectDataset(detail.value.id)
        if (page.value > pageCount.value - 1) page.value = pageCount.value - 1 // 删后页码回缩
      } catch (err) {
        errorMsg.value = extractError(err)
      } finally {
        gridBusy.value = false
      }
    },
  }
}

async function appendRow() {
  if (!detail.value || gridBusy.value) return
  const id = detail.value.id
  const seq = datasetLoadSeq
  gridBusy.value = true
  try {
    const r = await window.printpress.addRow(id)
    const summary = datasets.value.find(ds => ds.id === id)
    if (summary) summary.rowCount = r.rowCount
    if (activeId.value !== id || seq !== datasetLoadSeq || editingCell.value) return
    if (!(await selectDataset(id)) || detail.value?.id !== id || editingCell.value) return
    const last = detail.value.recordIds.indexOf(r.rowId)
    if (last < 0) return
    page.value = Math.floor(last / PAGE_SIZE)
    const firstKey = detail.value.columns[0]?.key
    if (firstKey) beginEdit(last, firstKey)
  } catch (err) {
    errorMsg.value = extractError(err)
  } finally {
    gridBusy.value = false
  }
}

async function goPage(p) {
  if (!(await prepareLeave())) return
  page.value = Math.min(Math.max(0, p), pageCount.value - 1)
}

// ---- 列级打印开关：默认停用，用户逐列激活后才进入模板设计页 ----
function isPrintOn(col) {
  return col.printOn === true
}

async function togglePrint(col) {
  if (!detail.value) return
  const next = !isPrintOn(col)
  try {
    await window.printpress.setColumnPrint(detail.value.id, col.key, next)
    col.printOn = next // 本地同步，不打断阅读位置
    // 同步侧栏摘要的激活数：徽标与置顶即时生效，无需重进页面
    const s = datasets.value.find((x) => x.id === detail.value.id)
    if (s) s.printCols = Math.max(0, (s.printCols || 0) + (next ? 1 : -1))
  } catch (err) {
    errorMsg.value = extractError(err)
  }
}

const photoSwitchBusy = ref(false)
async function togglePhotoMatch(col) {
  if (!detail.value || photoSwitchBusy.value) return
  const id = detail.value.id
  const key = detail.value.photoMatchColumn === col.key ? null : col.key
  photoSwitchBusy.value = true
  try {
    const result = await window.printpress.setPhotoMatchColumn(id, key)
    if (detail.value?.id === id) detail.value.photoMatchColumn = result.photoMatchColumn
    const summary = datasets.value.find(ds => ds.id === id)
    if (summary) summary.photoMatchColumn = result.photoMatchColumn
  } catch (err) { errorMsg.value = extractError(err) }
  finally { photoSwitchBusy.value = false }
}

async function commitRename() {
  const key = editingKey.value
  editingKey.value = ''
  if (!key || !detail.value) return
  try {
    const source = detail.value
    const saved = await window.printpress.renameColumn(source.id, key, editingAlias.value)
    if (source === detail.value) source.columns.find(item => item.key === key).alias = saved.alias
  } catch (err) {
    errorMsg.value = extractError(err)
  }
}

// ---- 列显隐：入口是列头 hover 才现的「▾」，回头路是工具栏的「已隐藏 N 列」胶囊 ----
// 列头已有两个热区（点名字改名、「印」开关），显隐只能再开一个极小的热区且默认隐身，
// 否则列头会挤成三个按钮。菜单 Teleport 到 body：th 上有 overflow:hidden
// （列名过长要出省略号），留在表头里的浮层会被裁掉。
const colMenu = ref(null) // { key, x, y }
const listMenu = ref(null) // { x, y }
const colMenuEl = ref(null)
const listMenuEl = ref(null)

const menuCol = computed(
  () => columns.value.find((c) => colMenu.value && c.key === colMenu.value.key) || null)

function closeMenus() {
  colMenu.value = null
  listMenu.value = null
}

/** 贴着触发器下沿弹，左右按窗口收边（表格可横向滚动，右端的列会顶到屏幕外） */
function menuPos(rect, width) {
  return {
    x: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
    y: Math.min(rect.bottom + 4, window.innerHeight - 40),
  }
}

function openColMenu(col, ev) {
  if (colMenu.value && colMenu.value.key === col.key) return closeMenus()
  listMenu.value = null
  colMenu.value = { key: col.key, ...menuPos(ev.currentTarget.getBoundingClientRect(), 200) }
}

function openListMenu(ev) {
  if (listMenu.value) return closeMenus()
  colMenu.value = null
  listMenu.value = menuPos(ev.currentTarget.getBoundingClientRect(), 220)
}

/**
 * 整体替换当前数据集的隐藏集。
 * 以 hiddenSet（只含真实存在的 key）为基准，顺带把盘上的旧 key 清掉。
 */
function applyHidden(keys) {
  const id = activeId.value
  if (!id) return
  hiddenColumns.value = withHidden(hiddenColumns.value, id, keys)
  persistDisplay()
}

function hideColumn(col) {
  if (!col || !canHideMoreCols.value) return
  applyHidden([...hiddenSet.value, col.key])
  closeMenus()
}

function showOnlyColumn(col) {
  if (!col) return
  applyHidden(columns.value.filter((c) => c.key !== col.key).map((c) => c.key))
  closeMenus()
}

function restoreColumns() {
  applyHidden([])
  closeMenus()
}

function toggleColumnVisible(col) {
  // 兜底：界面上「最后一个可见列」的复选框是禁用的，这里再挡一次
  if (!hiddenSet.value.has(col.key) && !canHideMoreCols.value) return
  const cur = hiddenSet.value
  applyHidden(cur.has(col.key) ? [...cur].filter((k) => k !== col.key) : [...cur, col.key])
}

function onDocMouseDown(e) {
  if (!colMenu.value && !listMenu.value) return
  // 触发器自己要排除：否则 mousedown 先关、click 再开，看起来像「点它关不掉」
  if (e.target && e.target.closest && e.target.closest('[data-menu-trigger]')) return
  for (const el of [colMenuEl.value, listMenuEl.value]) {
    if (el && el.contains(e.target)) return
  }
  closeMenus()
}

function onDocKey(e) {
  if (e.key === 'Escape') closeMenus()
}

/** 滚动 / 改窗口大小后 fixed 定位的菜单会跟触发器脱开，直接收起（菜单自己滚动不算） */
function onViewportChange(e) {
  const t = e && e.target
  if (t instanceof Node) {
    for (const el of [colMenuEl.value, listMenuEl.value]) {
      if (el && el.contains(t)) return
    }
  }
  closeMenus()
}

onMounted(() => {
  // The immediate navigation watcher loads the requested dataset itself.
  // A second load here would invalidate its request before beginEdit().
  if (!cellNav.req) refreshList().catch(err => { errorMsg.value = extractError(err) })
  // 不让历史读取阻塞表格，部分任务只作为提示，不改变累计全量次数。
  window.printpress.listJobs({ summaryOnly:true })
    .then(rows => { outputHistory.value = new Map(rows.map(row => [row.datasetId, row])) })
    .catch(() => { historyUnavailable.value = true })
  // 落盘偏好的读取已在 setup 阶段发起（见 prefsReady），这里不再重复读
  unbindImportProgress = window.printpress.onImportProgress((p) => {
    importProgress.value = p
  })
  document.addEventListener('mousedown', onDocMouseDown, true)
  document.addEventListener('keydown', onDocKey)
  window.addEventListener('scroll', onViewportChange, true)
  window.addEventListener('resize', onViewportChange)
})

onBeforeUnmount(() => {
  if (unbindImportProgress) unbindImportProgress()
  document.removeEventListener('mousedown', onDocMouseDown, true)
  document.removeEventListener('keydown', onDocKey)
  window.removeEventListener('scroll', onViewportChange, true)
  window.removeEventListener('resize', onViewportChange)
})

// ---- 去补录直达：打印中心校验弹窗点「第 N 行」→ 跳页、滚动到该格、直接进入编辑 ----
const flashCell = ref(null) // { rowIndex, key } 闪烁提示当前目标格
let flashTimer = null

watch(() => cellNav.req, async (req) => {
  if (!req) return
  try {
    // 隐藏状态来自落盘，必须先读到再判断「目标列是不是被藏了」——
    // 读盘是 setup 阶段发起的，这里等它落地（详见 prefsReady）
    await prefsReady
    if (cellNav.req !== req) return
    printStatus.value = 'all'
    dsSearch.value = ''
    if (!datasets.value.length) {
      await refreshList(req.datasetId)
    } else if (activeId.value !== req.datasetId || !detail.value) {
      await selectDataset(req.datasetId)
    }
    if (cellNav.req !== req || !detail.value) return
    if (detail.value.id !== req.datasetId) {
      errorMsg.value = '目标名单已变化，请重新校验'
      return
    }
    if (!detail.value.columns.some((c) => c.key === req.key) || !detail.value.rows[req.rowIndex]) {
      errorMsg.value = '该单元格不存在（数据可能已变动），请重新校验'
      return
    }
    // 目标列被隐藏时必须先展开：否则跳过来只看到一片空白，
    // 用户会以为「跳错了」，而不是「这列被我藏起来了」
    if (hiddenSet.value.has(req.key)) {
      applyHidden([...hiddenSet.value].filter((k) => k !== req.key))
    }
    page.value = Math.floor(req.rowIndex / PAGE_SIZE)
    await nextTick()
    if (cellNav.req !== req || detail.value?.id !== req.datasetId) return
    const el = document.querySelector(`[data-ri="${req.rowIndex}"][data-ck="${CSS.escape(req.key)}"]`)
    if (el) el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' })
    await beginEdit(req.rowIndex, req.key)
    returnToPrintAvailable.value = true
    flashCell.value = { rowIndex: req.rowIndex, key: req.key }
    clearTimeout(flashTimer)
    flashTimer = setTimeout(() => { flashCell.value = null }, 2600)
  } catch (err) {
    errorMsg.value = extractError(err)
  } finally {
    // 消费确认：处理完（含各条提前 return 的失败分支）立刻清空请求。
    // 只在还是同一条请求时清——处理期间用户可能又点了一次跳转，
    // 那条新请求不能被这里的收尾吃掉。
    if (cellNav.req === req) ackCell()
  }
}, { immediate: true }) // 打印页点击时本组件尚未挂载，挂载后需立即消费已到达的跳转请求


// 顶栏持有「导入表格」按钮：暴露动作与其状态，页面内不再重复一行。
defineExpose({ startImport, startImportForScene, importing, prepareLeave })
</script>

<template>
  <section
    class="page"
    :data-size="tableSize"
    @dragenter.prevent="onDragEnter"
    @dragover.prevent
    @dragleave="onDragLeave"
    @drop.prevent="onDrop"
  >
    <FeedbackNotice class="dataset-feedback" :error="cellSaveError || errorMsg" @close="cellSaveError ? cellSaveError = '' : errorMsg = ''" />
    <div v-if="datasets.length === 0" class="empty-hint">
      <button class="dropzone" :disabled="importing" @click="startImport">
        <span class="dropzone-main">{{ importing ? '导入中…' : '把文件拖到这里，或点击选择' }}</span>
        <span class="dropzone-sub">支持 {{ IMPORT_EXTS_TEXT }} · 多工作表可选 · 自动识别 UTF-8 / GBK 编码</span>
      </button>
      <p class="hint-sub">导入后字段从真实数据自动识别，第一行表头位置也会自动检测</p>
    </div>

    <div v-else class="layout">
      <aside class="ds-list">
        <label class="batch-row" title="按导入会话切换：一次导入的所有工作簿归为一个批次">
          <span class="batch-label">导入批次</span>
          <select
            class="batch-select"
            :value="activeBatch ? activeBatch.key : ''"
            :disabled="!batches.length"
            @change="activeBatchKey = $event.target.value"
          >
            <option v-for="b in batches" :key="b.key" :value="b.key">
              {{ b.fileName }}（{{ b.count }} 个{{ b.importedAt ? ` · ${b.importedAt.slice(0, 10)}` : '' }}）
            </option>
          </select>
        </label>
        <div class="ds-status-filter" role="group" aria-label="按全量出片记录筛选名单" title="按整份名单的出片记录筛选，含 PDF、图片和已提交的打印任务">
          <button
            v-for="option in PRINT_STATUS_OPTIONS"
            :key="option.value"
            type="button"
            :data-print-status="option.value"
            :aria-pressed="printStatus === option.value"
            :class="{ selected: printStatus === option.value }"
            @click="printStatus = option.value"
          >{{ option.label }} <span>{{ printStatusCounts[option.value] }}</span></button>
        </div>
        <input
          v-if="datasets.length > 6"
          v-model="dsSearch"
          class="ds-search"
          placeholder="搜索数据集…"
        />
        <button
          v-for="ds in shownDatasets"
          :key="ds.id"
          class="ds-item"
          :class="{ active: ds.id === activeId, printed: outputById.get(ds.id).fullCount > 0 }"
          :title="outputById.get(ds.id).text"
          @click="selectDataset(ds.id)"
        >
          <span class="ds-name-row">
            <span class="ds-name">{{ ds.name }}</span>
            <span v-if="outputById.get(ds.id).label" class="ds-printed-flag" :class="{ attention: outputById.get(ds.id).attention }">{{ outputById.get(ds.id).label }}</span>
            <span v-if="ds.printCols > 0" class="ds-print-flag" title="已激活的打印字段数">印 {{ ds.printCols }}</span>
            <span v-if="ds.photoMatchColumn" class="ds-photo-mark" title="已开启配图，自动置顶">图</span>
          </span>
          <span class="ds-meta">{{ ds.rowCount }} 行 × {{ ds.columnCount }} 列</span>
        </button>
        <p v-if="!shownDatasets.length" class="ds-none">当前批次没有符合筛选条件的名单</p>
        <button class="ds-dropzone" :disabled="importing" @click="startImport">
          <span class="ds-dropzone-main">{{ importing ? '导入中…' : '拖入文件到页面，或点击导入' }}</span>
          <span class="ds-dropzone-sub">.xlsx / .xls / .csv · 多工作表可选</span>
        </button>
      </aside>

      <div v-if="detail" class="ds-detail">
        <div class="detail-head">
          <div class="detail-description">
            <div class="detail-title" :title="activeSummary.name">{{ activeSummary.name }}</div>
            <div class="detail-sub">
              {{ detailSourceText }}
              · 共 {{ detail.rowCount }} 行
              · <span v-if="historyUnavailable">出片历史读取失败，请核对打印记录</span>
              <span v-else-if="detailOutput" :class="{ 'printed-note':detailOutput.label, attention:detailOutput.attention }">{{ detailOutput.text }}</span>
            </div>
          </div>
          <button class="btn-danger" @click="removeActiveBatch">
            {{ activeBatch && activeBatch.count > 1 ? `删除整批（${activeBatch.count} 个工作簿）` : '删除数据集' }}
          </button>
        </div>

        <h3 class="section-title">
          数据表格（点击单元格即可修改）
          <span class="grid-meta">{{ detail.rows.length }} 行 · 列头点名字改名，「印」控制字段是否进入模板设计页，「▾」控制这一列显示不显示</span>
        </h3>
        <div v-if="codeResult && codeResult.datasetId === detail.id" class="code-result" role="status">
          已生成 {{ codeResult.count }} 条编码，写入「{{ codeResult.columnName }}」列。
          <button aria-label="关闭提示" @click="codeResult = null">关闭</button>
        </div>
        <div v-if="returnToPrintAvailable" class="code-result" role="status">
          已定位到打印检查中的数据，修改后可返回打印中心。
          <button @click="returnToPrint">保存并返回打印中心</button>
        </div>
        <div class="grid-toolbar">
          <div class="grid-guidance">
            <span class="muted">配图　{{ columns.find(c => c.key === detail.photoMatchColumn)?.alias || detail.photoMatchColumn || '未启用（点击列头选择）' }}</span>
            <span class="tb-hint">空值打印时留空，补齐后再打印即可通过校验</span>
          </div>
          <button
            v-if="hiddenCount"
            class="hidden-pill"
            data-menu-trigger
            :class="{ on: listMenu }"
            title="点开可勾选要显示哪些列"
            @click="openListMenu($event)"
          >已隐藏 {{ hiddenCount }} 列 ▾</button>
          <div class="size-group" role="group" aria-label="表格字号">
            <span class="size-label">字号</span>
            <button
              v-for="opt in SIZE_OPTIONS"
              :key="opt.value"
              class="size-item"
              :class="{ on: tableSize === opt.value }"
              @click="setSize(opt.value)"
            >{{ opt.label }}</button>
          </div>
          <button class="btn-ghost" :disabled="gridBusy" @click="beginMerge">增量更新</button>
          <button class="btn-ghost" :disabled="gridBusy" @click="openCodeGenerator">生成编码</button>
          <button class="btn-ghost" :disabled="gridBusy" @click="appendRow">＋ 添加一行</button>
        </div>
        <div class="table-scroll">
          <table class="row-table edit-grid">
            <thead>
              <tr>
                <th class="rownum-col">#</th>
                <th v-for="col in visibleColumns" :key="col.key" :data-col-key="col.key" class="col-head">
                  <template v-if="editingKey === col.key">
                    <input
                      v-model="editingAlias"
                      class="alias-input"
                      @keyup.enter="commitRename"
                      @blur="commitRename"
                    />
                  </template>
                  <template v-else>
                    <span class="th-alias alias-text" title="点击修改列别名" @click="beginRename(col)">{{ col.alias }}</span>
                  </template>
                  <button
                    class="print-toggle"
                    :class="{ on: isPrintOn(col) }"
                    :title="isPrintOn(col) ? '已启用打印：点击取消启用' : '未启用：点击启用打印（字段将出现在模板设计页）'"
                    @click.stop="togglePrint(col)"
                  >印</button>
                  <button class="print-toggle photo-toggle" :class="{ on: detail.photoMatchColumn === col.key }" :aria-pressed="detail.photoMatchColumn === col.key" :data-photo-key="col.key" :disabled="photoSwitchBusy" :title="detail.photoMatchColumn === col.key ? '已按此列配图，点击关闭；每份名单只能启用一列' : '按此列匹配同名照片；自动取消上一列，缺图留白'" @click.stop="togglePhotoMatch(col)">配图</button>
                  <button
                    class="col-menu-btn"
                    data-menu-trigger
                    :class="{ on: colMenu && colMenu.key === col.key }"
                    title="显示 / 隐藏这一列"
                    @click.stop="openColMenu(col, $event)"
                  >▾</button>
                </th>
                <th class="op-col">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(row, idx) in pagedRows" :key="pageStart + idx"
                v-memo="[row, visibleColumns, gridBusy, editingCell?.rowIndex === pageStart + idx ? editingCell.key : null,
                  editingCell?.rowIndex === pageStart + idx ? editingValue : null, flashCell?.rowIndex === pageStart + idx ? flashCell.key : null]">
                <td class="rownum-col">{{ pageStart + idx + 1 }}</td>
                <td
                  v-for="col in visibleColumns"
                  :key="col.key"
                  class="cell"
                  :class="{
                    empty: !String(row[col.key]).trim(),
                    editing: editingCell && editingCell.rowIndex === pageStart + idx && editingCell.key === col.key,
                    flash: flashCell && flashCell.rowIndex === pageStart + idx && flashCell.key === col.key,
                  }"
                  :data-ri="pageStart + idx"
                  :data-ck="col.key"
                  :title="String(row[col.key] || '（空）点击填写')"
                  @click="beginEdit(pageStart + idx, col.key)"
                >
                  <input
                    v-if="editingCell && editingCell.rowIndex === pageStart + idx && editingCell.key === col.key"
                    v-model="editingValue"
                    class="cell-input"
                    v-cell-focus
                    @click.stop
                    @keyup.enter="commitEdit"
                    @keyup.esc="cancelEdit"
                    @blur="commitEdit"
                  />
                  <template v-else>{{ row[col.key] }}</template>
                </td>
                <td class="op-col">
                  <button class="row-del" :disabled="gridBusy" title="删除此行" @click="removeRow(pageStart + idx)">删</button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-if="pageCount > 1" class="pager">
          <button class="btn-ghost" :disabled="page === 0" @click="goPage(page - 1)">上一页</button>
          <span class="pager-info">第 {{ page + 1 }} / {{ pageCount }} 页</span>
          <button class="btn-ghost" :disabled="page >= pageCount - 1" @click="goPage(page + 1)">下一页</button>
        </div>
      </div>
    </div>

    <!-- 拖拽遮罩 -->
    <div v-if="dragDepth > 0" class="drag-mask">
      <div class="drag-box">
        <span class="drag-main">松开导入</span>
        <span class="drag-sub">支持 {{ IMPORT_EXTS_TEXT }}</span>
      </div>
    </div>

    <MergeDialog v-if="mergeOpen && detail" :dataset="detail" @close="mergeOpen = false" @applied="merged" />
    <CodeGeneratorDialog :open="codeOpen" :dataset="detail" @close="codeOpen = false" @applied="onCodesApplied" />

    <!-- 工作表选择弹窗 -->
    <div v-if="sheetPicker" class="onboard-mask">
      <div class="sheet-dialog">
        <div class="sheet-head">
          <div>
            <div class="sheet-title">{{ sheetPicker.fileName }}</div>
            <div class="sheet-sub">共 {{ sheetItems.length }} 个工作表，勾选要导入的部分，表头行可手动修正</div>
          </div>
          <div class="mode-group">
            <label class="mode-item" :class="{ on: importMode === 'split' }">
              <input v-model="importMode" type="radio" value="split" /> 每表一个数据集
            </label>
            <label class="mode-item" :class="{ on: importMode === 'merge' }">
              <input v-model="importMode" type="radio" value="merge" /> 合并为一个（加来源列）
            </label>
          </div>
        </div>

        <div class="sheet-toolbar">
          <input v-model="sheetSearch" class="sheet-search" placeholder="搜索工作表名称…" />
          <span class="sheet-count">已选 {{ checkedCount }} / {{ sheetItems.length }}</span>
        </div>

        <div class="sheet-list">
          <div v-for="s in filteredSheets" :key="s.name" class="sheet-row" :class="{ on: s.checked }">
            <label class="sheet-check">
              <input v-model="s.checked" type="checkbox" />
              <span class="sheet-name" :title="s.name">{{ s.name }}</span>
            </label>
            <span class="sheet-meta">{{ s.dataRows }} 行 × {{ s.colCount }} 列</span>
            <span v-if="s.headerPreview.length" class="sheet-preview" :title="s.headerPreview.join(' | ')">
              表头：{{ s.headerPreview.join(' · ') }}
            </span>
            <label class="sheet-hr" title="表头所在行（0 = 自动检测）；从该行起为表头+数据">
              表头
              <input v-model.number="s.headerInput" type="number" min="-1" class="hr-input" />
            </label>
          </div>
          <div v-if="!filteredSheets.length" class="sheet-none">无匹配的工作表</div>
        </div>

        <div v-if="sheetBusy && importProgress" class="import-progress">
          <div class="progress-head">
            <span class="progress-label">{{ importProgress.label }}</span>
            <span class="progress-pct">{{ importProgress.pct }}%</span>
          </div>
          <div class="progress-track">
            <div class="progress-fill" :style="{ width: importProgress.pct + '%' }"></div>
          </div>
        </div>

        <div class="sheet-foot">
          <span v-if="pickerError" class="error-text">{{ pickerError }}</span>
          <span class="tb-spacer"></span>
          <button class="btn-ghost" :disabled="sheetBusy" @click="closeSheetPicker">取消</button>
          <button class="btn-primary" :disabled="sheetBusy || !checkedCount" @click="confirmImport">
            {{ sheetBusy ? '导入中…' : `导入 ${checkedCount} 个表` }}
          </button>
        </div>
      </div>
    </div>

    <!-- 危险操作确认（删除数据集/行） -->
    <ConfirmDialog
      v-if="pendingConfirm"
      title="确认删除"
      :message="pendingConfirm.message"
      confirm-text="删除"
      @confirm="onConfirmConfirmed"
      @cancel="pendingConfirm = null"
    />

    <!-- 列显隐菜单：Teleport 到 body —— th 上有 overflow:hidden，留在表头里会被裁掉 -->
    <Teleport to="body">
      <div
        v-if="colMenu && menuCol"
        ref="colMenuEl"
        class="col-menu"
        :style="{ left: colMenu.x + 'px', top: colMenu.y + 'px' }"
      >
        <button
          class="cm-item"
          :disabled="!canHideMoreCols"
          :title="canHideMoreCols ? '' : '至少要保留一列'"
          @click="hideColumn(menuCol)"
        >隐藏此列</button>
        <button
          class="cm-item"
          :disabled="columns.length < 2"
          @click="showOnlyColumn(menuCol)"
        >只看此列</button>
        <button v-if="hiddenCount" class="cm-item" @click="restoreColumns">
          恢复全部隐藏的列（{{ hiddenCount }}）
        </button>
        <div class="cm-hint">仅隐藏显示，不影响「印」与打印</div>
      </div>

      <div
        v-if="listMenu"
        ref="listMenuEl"
        class="col-menu list-menu"
        :style="{ left: listMenu.x + 'px', top: listMenu.y + 'px' }"
      >
        <div class="cm-title">显示哪些列（取消勾选即隐藏）</div>
        <label v-for="col in columns" :key="col.key" class="cm-check">
          <input
            type="checkbox"
            :checked="!hiddenSet.has(col.key)"
            :disabled="!hiddenSet.has(col.key) && !canHideMoreCols"
            @change="toggleColumnVisible(col)"
          />
          <span class="cm-check-label" :title="col.alias">{{ col.alias }}</span>
          <span v-if="isPrintOn(col)" class="cm-print-flag" title="该列已激活打印字段">印</span>
        </label>
        <button class="cm-item cm-restore" :disabled="!hiddenCount" @click="restoreColumns">全部显示</button>
      </div>
    </Teleport>
  </section>
</template>

<style scoped>
.code-result { padding: 8px 12px; margin: 8px 0; background: var(--cinnabar-soft); color: var(--ink); border-radius: 6px; font-size: 13px; }
.code-result button { margin-left: 8px; color: var(--ink-2); background: transparent; border: 0; cursor: pointer; }
.error-text {
  font-size: 12px;
  color: var(--danger);
}

.btn-primary {
  padding: 8px 20px;
  border: 1px solid var(--cinnabar);
  border-radius: 6px;
  background: var(--accent-solid);
  color: var(--on-accent);
  font-size: 14px;
}

.btn-primary:active:not(:disabled) { background: var(--accent-active); border-color: var(--accent-active); color: var(--on-accent-active); }

.btn-primary:disabled {
  opacity: 0.6;
  cursor: default;
}

.btn-danger {
  padding: 6px 14px;
  border: 1px solid var(--line-strong);
  border-radius: 6px;
  background: var(--paper-card);
  color: var(--danger);
  font-size: 12px;
}

.btn-danger:hover, .btn-danger:active:not(:disabled) {
  border-color: var(--danger);
  background: var(--danger-soft);
}

.empty-hint {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  margin-top: 12vh;
}

.hint-sub { font-size: 12px; color: var(--stone); margin: 0; }

.dropzone {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  width: 460px;
  padding: 44px 24px;
  border: 2px dashed var(--line-strong);
  border-radius: 12px;
  background: var(--paper-card);
  transition: border-color 0.15s, background 0.15s;
}

.dropzone:hover {
  border-color: var(--cinnabar);
  background: var(--cinnabar-soft);
}

.dropzone-main { font-size: 15px; color: var(--ink); font-weight: 600; }
.dropzone-sub { font-size: 12px; color: var(--stone); }

.drag-mask {
  position: fixed;
  inset: 0;
  z-index: 150;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(30, 26, 20, 0.55);
  pointer-events: none; /* 让 drop 落到下层根节点，遮罩只作视觉提示 */
}

.drag-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 48px 72px;
  border: 2px dashed var(--cinnabar);
  border-radius: 14px;
  background: var(--paper-card);
}

.drag-main { font-size: 18px; font-weight: 700; color: var(--accent-ink); }
.drag-sub { font-size: 12px; color: var(--ink-2); }

/*
 * 工作表选择弹窗的遮罩。App.vue 里也有 .onboard-mask，但那是 scoped 的——
 * 只作用于 App 自己的模板；这里的同名类不继承它的样式，必须自己声明，
 * 否则弹窗没有 fixed 居中遮罩，会掉进文档流被页面布局挤到角落。
 */
.onboard-mask {
  position: fixed;
  inset: 0;
  background: rgba(30, 26, 20, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 200;
}

.sheet-dialog {
  display: flex;
  flex-direction: column;
  width: 640px;
  max-height: 78vh;
  background: var(--paper-card);
  border: 1px solid var(--line-strong);
  border-radius: 12px;
  padding: 20px 22px;
  box-shadow: var(--shadow);
}

.sheet-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 14px;
}

.sheet-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--ink);
  max-width: 300px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sheet-sub { font-size: 12px; color: var(--stone); margin-top: 4px; }

.mode-group { display: flex; flex-direction: column; gap: 4px; }

.mode-item {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--ink-2);
  cursor: pointer;
  padding: 3px 10px;
  border: 1px solid var(--line);
  border-radius: 6px;
}

.mode-item.on {
  border-color: var(--cinnabar);
  color: var(--accent-ink);
  background: var(--cinnabar-soft);
}

.sheet-toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 10px;
}

.sheet-search {
  flex: 1;
  padding: 6px 10px;
  border: 1px solid var(--line-strong);
  border-radius: 6px;
  background: var(--input-bg);
  color: var(--ink);
  font-size: 13px;
}

.sheet-count { font-size: 12px; color: var(--ink-2); flex-shrink: 0; }

.sheet-list {
  flex: 1;
  min-height: 160px;
  overflow-y: auto;
  border: 1px solid var(--line);
  border-radius: 6px;
}

.sheet-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--line);
  font-size: 12px;
}

.sheet-row.on { background: var(--cinnabar-soft); }

.sheet-check {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 190px;
  cursor: pointer;
}

.sheet-name {
  font-size: 13px;
  color: var(--ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sheet-meta { flex-shrink: 0; color: var(--stone); }

.sheet-preview {
  flex: 1;
  min-width: 0;
  color: var(--ink-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sheet-hr { display: flex; align-items: center; gap: 6px; color: var(--ink-2); flex-shrink: 0; }

.hr-input {
  width: 56px;
  padding: 2px 6px;
  border: 1px solid var(--line-strong);
  border-radius: 4px;
  background: var(--input-bg);
  color: var(--ink);
  font-size: 12px;
}

.sheet-none { padding: 28px; text-align: center; color: var(--stone); font-size: 13px; }

.import-progress {
  margin-top: 14px;
}

.progress-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  margin-bottom: 6px;
}

.progress-label {
  font-size: 12px;
  color: var(--ink-2);
}

.progress-pct {
  font-size: 12px;
  color: var(--accent-ink);
  font-variant-numeric: tabular-nums;
}

.progress-track {
  height: 6px;
  border-radius: 3px;
  background: var(--line);
  overflow: hidden;
}

.progress-fill {
  height: 100%;
  border-radius: 3px;
  background: var(--cinnabar);
  transition: width 0.25s ease;
}

.sheet-foot {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 14px;
}

.tb-spacer { flex: 1; }

.btn-ghost {
  padding: 6px 16px;
  border: 1px solid var(--line-strong);
  border-radius: 6px;
  background: var(--paper-card);
  color: var(--ink-2);
  font-size: 13px;
}

.btn-ghost:hover { border-color: var(--ink-2); }

.layout {
  display: flex;
  gap: 20px;
  align-items: flex-start;
}

.ds-list {
  width: 240px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ds-search {
  padding: 6px 10px;
  border: 1px solid var(--line-strong);
  border-radius: 6px;
  background: var(--input-bg);
  color: var(--ink);
  font-size: 12px;
}

.ds-status-filter { display: flex; gap: 4px; }
.ds-status-filter button {
  flex: 1 1 auto;
  white-space: nowrap;
  padding: 6px 3px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--paper-card);
  color: var(--ink-2);
  font-size: 12px;
}
.ds-status-filter button span { font-size: 11px; opacity: 0.75; }
.ds-status-filter button.selected {
  border-color: var(--cinnabar);
  background: var(--cinnabar-soft);
  color: var(--accent-ink);
}

.batch-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.batch-label {
  font-size: 11px;
  color: var(--stone);
}

/* 主题属性（底色/描线/圆角/内距）一律走 theme.css 的原生控件基座，这里只管布局 */
.batch-select {
  font-size: 12px;
  width: 100%;
}

.ds-none {
  margin: 0;
  padding: 12px 0;
  text-align: center;
  font-size: 12px;
  color: var(--stone);
}

.ds-dropzone {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  margin-top: 10px;
  padding: 16px 12px;
  border: 1.5px dashed var(--line-strong);
  border-radius: 8px;
  background: var(--paper);
  transition: border-color 0.15s, background 0.15s;
}

.ds-dropzone:hover {
  border-color: var(--cinnabar);
  background: var(--cinnabar-soft);
}

.ds-dropzone-main { font-size: 13px; color: var(--ink-2); font-weight: 600; }
.ds-dropzone-sub { font-size: 11px; color: var(--stone); }

.ds-item {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--paper-card);
  text-align: left;
}

.ds-item:hover { border-color: var(--line-strong); }

.ds-item.active {
  border-color: var(--cinnabar);
  background: var(--cinnabar-soft);
}

.ds-name-row {
  display: flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
}

.ds-name {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ds-print-flag {
  flex-shrink: 0;
  padding: 0 6px;
  border-radius: 8px;
  font-size: 11px;
  font-weight: 600;
  color: var(--on-accent);
  background: var(--accent-solid);
  line-height: 1.5;
}

/* 已配图标记：名字后就显示一个「图」字，与「印 N」同一行，不另起 pill */
.ds-photo-mark {
  flex-shrink: 0;
  font-size: 11px;
  font-weight: 600;
  color: var(--warn);
}

.ds-meta { font-size: 11px; color: var(--stone); }

/* 已打印过的工作簿：淡赭弱化底色——打过的不用再看，未打的保持白纸显眼（遗漏一眼可辨） */
.ds-item.printed { background: var(--ok-soft); }

.ds-printed-flag {
  flex-shrink: 0;
  padding: 0 6px;
  border-radius: 8px;
  font-size: 11px;
  font-weight: 600;
  color: var(--ok);
  border: 1px solid var(--ok);
  line-height: 1.5;
}

.ds-detail { flex: 1; min-width: 0; }

.detail-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  margin-bottom: 16px;
}

.detail-description { flex: 1 1 232px; min-width: 0; overflow-wrap: anywhere; }
.detail-head .btn-danger { margin-left: auto; white-space: nowrap; }
.detail-title { font-size: 16px; font-weight: 600; color: var(--ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.detail-sub { font-size: 12px; color: var(--stone); margin-top: 4px; }
.printed-note { color: var(--ok); }
.ds-printed-flag.attention, .printed-note.attention { color: var(--warn); border-color: currentColor; }

.section-title {
  font-size: 14px;
  color: var(--ink);
  margin: 20px 0 8px;
  padding-left: 8px;
  border-left: 3px solid var(--line-strong);
}

.alias-text {
  cursor: pointer;
  color: var(--ink);
  border-bottom: 1px dashed var(--line-strong);
}

.alias-text:hover { color: var(--accent-ink); }

.alias-input {
  padding: 2px 6px;
  border: 1px solid var(--cinnabar);
  border-radius: 4px;
  font-size: 12px;
  width: 90px;
  background: var(--paper-card);
  color: var(--ink);
}

.table-scroll {
  overflow-x: auto;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--paper-card);
}

.row-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}

.row-table th, .row-table td {
  text-align: left;
  padding: 6px 10px;
  border-bottom: 1px solid var(--line);
  white-space: nowrap;
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.row-table th {
  color: var(--ink-2);
  background: var(--paper);
  font-weight: 600;
  position: sticky;
  top: 0;
}

.row-table td.empty { color: var(--stone); font-style: italic; }
.row-table td.empty::before { content: '空'; opacity: 0.6; }

/* ---- 可编辑数据表格 ---- */
.section-title { display: flex; align-items: baseline; gap: 10px; }
.grid-meta { font-size: 12px; font-weight: 400; color: var(--stone); }

.grid-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
}
.grid-guidance {
  display:flex; flex:1 0 330px; flex-wrap:wrap;
  max-width:100%; gap:4px 12px; align-items:center; overflow-wrap:anywhere;
}
.grid-guidance .muted { color:var(--ink-2); font-size:12px }
.grid-toolbar button, .grid-toolbar .size-group { flex:none; white-space:nowrap }
.tb-hint { font-size:12px; color:var(--ink-2) }
@media (max-width:1320px) {
  .grid-guidance { flex-basis:100% }
  .grid-toolbar .size-group { margin-right:auto }
}

.edit-grid td.cell {
  cursor: text;
  min-width: 80px;
  transition: background 0.12s;
}
.edit-grid td.cell:hover { background: var(--cinnabar-soft); }
.edit-grid td.cell.editing { padding: 2px 4px; }
.edit-grid td.cell.editing::before { content: none; }
.edit-grid td.cell.editing { font-style: normal; color: var(--ink); }

/* 去补录直达：目标格闪烁提示（朱砂描边脉动两次） */
.edit-grid td.cell.flash {
  animation: cell-flash 1.2s ease-in-out 2;
}
@keyframes cell-flash {
  0%, 100% { box-shadow: inset 0 0 0 0 transparent; }
  50% { box-shadow: inset 0 0 0 2px var(--cinnabar); }
}

.cell-input {
  width: 100%;
  min-width: 90px;
  padding: 2px 6px;
  border: 1px solid var(--cinnabar);
  border-radius: 4px;
  background: var(--paper-card);
  color: var(--ink);
  font-size: 12px;
  font-family: inherit;
  outline: none;
}

.rownum-col, .op-col {
  width: 44px;
  text-align: center !important;
  color: var(--stone);
  background: var(--paper);
  font-size: 11px;
}

/* ---- 列级打印开关 + 列显隐 ---- */
.col-head { white-space: nowrap; }
/* 列名必须出省略号：th 有 max-width + overflow:hidden，名字一长就会把后面的
   「印」和「▾」挤出可视区，两个开关都点不到 */
.th-alias {
  display: inline-block;
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  vertical-align: middle;
  margin-right: 6px;
}

.print-toggle {
  padding: 1px 7px;
  border: 1px solid var(--line-strong);
  border-radius: 4px;
  background: transparent;
  color: var(--stone);
  font-size: 11px;
  line-height: 1.4;
  cursor: pointer;
  opacity: 0.7; /* 灰度态 = 未启用 */
  transition: color 0.12s, border-color 0.12s, background 0.12s, opacity 0.12s;
}
.print-toggle:hover { border-color: var(--cinnabar); color: var(--accent-ink); opacity: 1; }
.print-toggle.on {
  border-color: var(--cinnabar);
  background: var(--accent-solid);
  color: var(--on-accent);
  opacity: 1;
  font-weight: 600;
}

/* 列头「▾」：默认隐身，hover 才现——列头已有「改名 / 印」两个热区，
   第三个只该在需要时出现。opacity 而非 display，避免 hover 时列宽抖动 */
.col-menu-btn {
  margin-left: 2px;
  padding: 0 3px;
  border: none;
  background: transparent;
  color: var(--stone);
  font-size: 11px;
  line-height: 1.4;
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.12s, color 0.12s;
}
.col-head:hover .col-menu-btn,
.col-menu-btn.on,
.col-menu-btn:focus-visible { opacity: 0.75; }
.col-menu-btn:hover { color: var(--accent-ink); opacity: 1; }

/* 工具栏的回头路：只在真有隐藏列时出现，是用户唯一的「找回列」入口 */
.hidden-pill {
  padding: 4px 10px;
  border: 1px solid var(--cinnabar);
  border-radius: 12px;
  background: var(--cinnabar-soft);
  color: var(--accent-ink);
  font-size: 12px;
}
.hidden-pill:hover { background: var(--accent-solid); color: var(--on-accent); }

/* 浮层菜单（Teleport 到 body）：th 的 overflow:hidden 会裁掉留在表头里的浮层 */
.col-menu {
  position: fixed;
  z-index: 200;
  min-width: 200px;
  padding: 4px;
  border: 1px solid var(--line-strong);
  border-radius: 8px;
  background: var(--paper-card);
  box-shadow: var(--shadow);
}
.cm-item {
  display: block;
  width: 100%;
  padding: 7px 10px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--ink);
  font-size: 13px;
  text-align: left;
}
.cm-item:hover:not(:disabled) { background: var(--cinnabar-soft); color: var(--accent-ink); }
.cm-item:disabled { color: var(--stone); cursor: default; }
.cm-hint {
  margin-top: 4px;
  padding: 6px 10px 4px;
  border-top: 1px solid var(--line);
  font-size: 11px;
  color: var(--stone);
}
.list-menu { max-height: 320px; overflow-y: auto; }
.cm-title { padding: 6px 10px 4px; font-size: 11px; color: var(--stone); }
.cm-check {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 10px;
  border-radius: 5px;
  font-size: 13px;
  color: var(--ink);
  cursor: pointer;
}
.cm-check:hover { background: var(--cinnabar-soft); }
.cm-check-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 在菜单里就标出哪些列已激活「印」：免得用户为了看一眼又得关掉菜单 */
.cm-print-flag {
  flex-shrink: 0;
  padding: 0 5px;
  border-radius: 8px;
  background: var(--accent-solid);
  color: var(--on-accent);
  font-size: 10px;
  line-height: 1.5;
}
.cm-restore { margin-top: 4px; }

.row-del {
  padding: 1px 7px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--stone);
  font-size: 11px;
  cursor: pointer;
}
.row-del:hover { color: var(--danger); border-color: var(--danger); }

.pager {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 14px;
  margin-top: 12px;
}
.pager-info { font-size: 12px; color: var(--ink-2); }

/* ---- 表格字号档位（阅读体验用户自调） ---- */
.size-group {
  display: flex;
  align-items: center;
  gap: 0;
  border: 1px solid var(--line-strong);
  border-radius: 6px;
  overflow: hidden;
}
.size-label {
  padding: 4px 8px;
  font-size: 12px;
  color: var(--stone);
  background: var(--paper);
}
.size-item {
  padding: 4px 10px;
  border: none;
  border-left: 1px solid var(--line);
  background: var(--paper-card);
  color: var(--ink-2);
  font-size: 12px;
  cursor: pointer;
}
.size-item:hover { color: var(--accent-ink); }
.size-item.on {
  background: var(--cinnabar-soft);
  color: var(--accent-ink);
  font-weight: 600;
}

.page[data-size='s'] .edit-grid { font-size: 11px; }
.page[data-size='m'] .edit-grid { font-size: 12px; }
.page[data-size='l'] .edit-grid { font-size: 14px; }
.page[data-size='xl'] .edit-grid { font-size: 16px; }

.page[data-size='l'] .edit-grid td.cell { min-width: 100px; }
.page[data-size='xl'] .edit-grid td.cell { min-width: 120px; }
.cell-input { font-size: inherit; }
.size-item, .row-del { font-size: 12px; }
</style>
