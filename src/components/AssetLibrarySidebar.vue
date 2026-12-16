<script>
/**
 * 模块级（不是组件级）：同一批「原件已被删除」在**同一个应用会话内只提示一次**。
 * 放在组件里的话，侧栏每关一次再开就会重弹一遍，同一件事提醒 N 次等于骚扰。
 */
const reportedMissing = new Set()
</script>

<script setup>
/**
 * 本地素材库侧栏（v0.5.0 M1）。
 *
 * 只做「给人看的元数据」：搜索、标签、收藏、归档/恢复。列表只展示已收藏的
 * library 原件；工程内未收藏图片的「加入素材库」入口在父组件的图层行上
 * （2026-10 去重：同一张图不再同时出现在「图层」「当前工程的图」「素材库」三处）。
 * 原件永远从 design-assets 读，缩略图只是列表缓存（缺了也能用原件兜底）。
 * 点击素材时把 assetId 交给父组件，由它做「会话保护 + 一次性撤销」的入画板，
 * 本组件不碰 design / commit，避免两边撤销栈打架。
 */
import { ref, reactive, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { trashNav } from '../lib/asset-trash.js'
import { toUserMessage } from '../../electron/user-error.cjs'
import { draftAssetIds } from '../lib/asset-drafts.js'
import { formatBytes } from '../lib/format-bytes.cjs'

const emit = defineEmits(['insert', 'error'])

const pp = window.printpress
const mediaUrl = (relative) =>
  relative ? `pp://media/${String(relative).split('/').map(encodeURIComponent).join('/')}` : ''

const items = ref([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(60)
const allTags = ref([])
const query = ref('')
const activeTags = ref([])
const favoriteOnly = ref(false)
const includeArchived = ref(false)
const category = ref('design')
const usage = ref(null)
const usageOpen = ref(false)
const auditOpen = ref(false), audit = ref(null)
const auditPages = reactive({ groupsPage: 1, assetsPage: 1, issuesPage: 1 })
let auditTimer = null, auditAlive = true, auditRequest = 0
async function refreshAudit() {
  clearTimeout(auditTimer)
  const request = ++auditRequest
  try {
    const result = await pp.assetAuditStatus({ ...auditPages })
    if (!auditAlive || !auditOpen.value || request !== auditRequest) return
    audit.value = result
    if (['starting', 'enumerating', 'checking', 'references'].includes(result.phase) || result.maintenance?.phase === 'running') auditTimer = setTimeout(refreshAudit, 1000)
  } catch (err) { if (auditAlive && auditOpen.value && request === auditRequest) error.value = toUserMessage(err) }
}
async function toggleAudit() {
  auditOpen.value = !auditOpen.value
  auditRequest++
  clearTimeout(auditTimer)
  if (auditOpen.value) await refreshAudit()
}
async function restartAudit() { try { Object.assign(auditPages, { groupsPage: 1, assetsPage: 1, issuesPage: 1 }); await pp.assetAuditStart(); await refreshAudit() } catch (err) { error.value = toUserMessage(err) } }
async function cancelAudit() { try { auditRequest++; clearTimeout(auditTimer); audit.value = await pp.assetAuditCancel() } catch (err) { error.value = toUserMessage(err) } }
async function changeAuditPage(key, page) { auditPages[key] = page; await refreshAudit() }
let searchTimer, listRequest = 0
onBeforeUnmount(() => { auditAlive = false; listRequest++; clearTimeout(searchTimer); clearTimeout(auditTimer) })
const loading = ref(false)
const error = ref('')
const editing = reactive({ id: null, name: '', tags: '' })

const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize.value)))
const hasFilters = computed(
  () => !!query.value.trim() || activeTags.value.length || favoriteOnly.value || includeArchived.value,
)

async function refresh() {
  clearTimeout(searchTimer)
  const request = ++listRequest
  loading.value = true
  error.value = ''
  try {
    const res = await pp.listAssets({
      query: query.value.trim() || undefined,
      category: category.value,
      tags: activeTags.value.length ? activeTags.value : undefined,
      favoriteOnly: favoriteOnly.value || undefined,
      includeArchived: includeArchived.value || undefined,
      page: page.value,
      pageSize: pageSize.value,
    })
    if (request !== listRequest) return
    items.value = res.items || []
    total.value = res.total || 0
    page.value = res.page || 1
    pageSize.value = res.pageSize || pageSize.value
    noteMissing(res.missing)
    if (auditOpen.value) refreshAudit()
  } catch (err) {
    if (request !== listRequest) return
    error.value = toUserMessage(err)
    items.value = []
    total.value = 0
  } finally {
    if (request === listRequest) loading.value = false
  }
}

async function refreshTags() {
  try {
    allTags.value = await pp.listAssetTags()
  } catch {
    allTags.value = []
  }
}

// 缩略图缺失（纯 Node 入库 / 缓存被清 / 生成失败）时，**直接让 pp://media 服务原件**：
// 主进程的 pp 协议认得 `asset_<sha256>`，会解析成 design-assets 里的真实文件，
// 不用再往渲染层搬一次路径，也不必为每张图多打一次 IPC。
// 缩略图文件本身坏掉（被清缓存）也走同一条退路；连原件都读不出才落回「图」占位。
const brokenThumbs = reactive({})    // assetId → 缩略图加载失败，改用原件
const brokenOriginals = reactive({}) // assetId → 原件也读不出，落回占位

function thumbUrl(item) {
  if (brokenOriginals[item.assetId]) return ''
  if (item.thumbFile && !brokenThumbs[item.assetId]) return mediaUrl(item.thumbFile)
  return mediaUrl(item.assetId)
}
function onThumbError(item) {
  if (item.thumbFile && !brokenThumbs[item.assetId]) { brokenThumbs[item.assetId] = true; return }
  brokenOriginals[item.assetId] = true
}

// 原件已被删除的条目：后端已把它们挡在列表外，这里只负责把「发生过什么」告诉用户。
const missingNotice = ref([])
function noteMissing(list) {
  const fresh = (Array.isArray(list) ? list : []).filter((m) => m && m.assetId && !reportedMissing.has(m.assetId))
  if (!fresh.length) return
  for (const m of fresh) reportedMissing.add(m.assetId)
  missingNotice.value = missingNotice.value.concat(fresh)
}
function dismissMissing() {
  missingNotice.value = []
}

function resetPage() {
  page.value = 1
}
function onSearch() {
  resetPage()
  clearTimeout(searchTimer)
  listRequest++
  searchTimer = setTimeout(refresh, 150)
}
function toggleTag(tag) {
  const i = activeTags.value.indexOf(tag)
  if (i >= 0) activeTags.value.splice(i, 1)
  else activeTags.value.push(tag)
  resetPage()
  refresh()
}
function toggleFavorite() {
  favoriteOnly.value = !favoriteOnly.value
  resetPage()
  refresh()
}
function toggleArchived() {
  includeArchived.value = !includeArchived.value
  resetPage()
  refresh()
}
function selectCategory(value) {
  category.value = value
  resetPage()
  refresh()
}
const usageBusy = ref(false)
async function readUsage() {
  usageBusy.value = true
  error.value = ''
  try { usage.value = await pp.assetUsage(draftAssetIds()); usageOpen.value = true }
  catch (err) { usage.value = null; usageOpen.value = false; error.value = toUserMessage(err) }
  finally { usageBusy.value = false }
}
function toggleUsage() {
  if (usageOpen.value) usageOpen.value = false
  else if (!usageBusy.value) readUsage()
}
function prevPage() {
  if (page.value > 1) {
    page.value--
    refresh()
  }
}
function nextPage() {
  if (page.value < totalPages.value) {
    page.value++
    refresh()
  }
}

async function importDialog() {
  error.value = ''
  try {
    const res = await pp.importAssetDialog()
    if (res && !res.canceled) {
      await refreshTags()
      await refresh()
    }
  } catch (err) {
    error.value = toUserMessage(err)
  }
}

// 打开素材库原件文件夹（design-assets/）：路径由主进程按数据目录推导，
// 前端只发「打开」这件事本身——`shell.openPath` 会启动系统程序，不让渲染层传路径（I-28）。
async function openFolder() {
  error.value = ''
  try {
    await pp.openAssetFolder()
  } catch (err) {
    error.value = toUserMessage(err)
  }
}

// 点击素材 → 交给父组件做会话保护 + 入画板（一次性撤销）
async function pick(item) {
  try {
    if (category.value === 'photo') await pp.adoptAsset(item.assetId)
    emit('insert', item.assetId)
    if (category.value === 'photo') await refresh()
  } catch (err) { error.value = toUserMessage(err) }
}

async function toggleFavoriteItem(item) {
  try {
    await pp.updateAsset(item.assetId, { favorite: !item.favorite })
    await refresh()
  } catch (err) {
    error.value = toUserMessage(err)
  }
}
async function archiveItem(item) {
  try {
    await pp.archiveAsset(item.assetId)
    await refresh()
  } catch (err) {
    error.value = toUserMessage(err)
  }
}
async function restoreItem(item) {
  try {
    await pp.restoreAsset(item.assetId)
    await refresh()
  } catch (err) {
    error.value = toUserMessage(err)
  }
}

function startEdit(item) {
  editing.id = item.assetId
  editing.name = item.displayName || ''
  editing.tags = (item.tags || []).join('、')
}
function cancelEdit() {
  editing.id = null
  editing.name = ''
  editing.tags = ''
}
async function saveEdit(item) {
  const tags = editing.tags
    .split(/[、,，\s]+/)
    .map((t) => t.trim())
    .filter(Boolean)
  try {
    await pp.updateAsset(item.assetId, { displayName: editing.name.trim() || item.displayName, tags })
    cancelEdit()
    await refresh()
  } catch (err) {
    error.value = toUserMessage(err)
  }
}

// I-32 Keep the selection bound to the exact files shown by the scan.
const orphans = ref([]), selection = ref(new Set()), orphanPage = ref(1)
const cleanupBusy = ref(''), cleanupMessage = ref(''), cleanupFailed = ref(false)
const pools = { 'design-assets': '素材库', 'ephemeral-assets': '临时底图', 'photo-assets': '名单照片' }
const visibleOrphans = computed(() => orphans.value.slice((orphanPage.value - 1) * 10, orphanPage.value * 10))
const orphanPages = computed(() => Math.ceil(orphans.value.length / 10))
const selectedOrphans = computed(() => orphans.value.filter(item => selection.value.has(item.hash)))
const selectedBytes = computed(() => selectedOrphans.value.reduce((sum, item) => sum + item.bytes, 0))
function selectOrphans(all) { selection.value = new Set(all ? orphans.value.map(item => item.hash) : []) }
function cancelPurge() {
  orphans.value = []
  orphanPage.value = 1
  selectOrphans(false)
}
async function scanOrphans() {
  if (cleanupBusy.value) return
  cancelPurge()
  cleanupBusy.value = '正在核对引用和文件…'
  cleanupMessage.value = ''; cleanupFailed.value = false
  try {
    const { items, skipped } = await pp.listAssetOrphans(draftAssetIds(), true)
    orphans.value = items
    selectOrphans(items.length === 1)
    if (!items.length) cleanupMessage.value = '没有可清理的原件。'
    if (skipped) cleanupMessage.value += `已保留 ${skipped} 组多份副本或校验异常的文件。`
  } catch (err) {
    cleanupFailed.value = true; cleanupMessage.value = toUserMessage(err)
  } finally { cleanupBusy.value = '' }
}
watch(() => trashNav.change, async change => {
  cleanupMessage.value = change.message
  cleanupFailed.value = false
  try {
    if (change.action === 'restore') {
      cancelPurge()
      await refresh()
      if (auditOpen.value && audit.value?.report) await restartAudit()
    }
    if (usageOpen.value) await readUsage()
  } catch (err) { cleanupFailed.value = true; cleanupMessage.value = toUserMessage(err) }
})
async function confirmPurge() {
  const items = selectedOrphans.value
  if (!items.length || cleanupBusy.value) return
  cleanupBusy.value = '正在复核并清理…'
  try {
    const res = await pp.purgeAssetOrphans(items.map(i => i.hash), draftAssetIds(), items.map(i => i.fingerprint))
    const parts = [`已移入回收站 ${res.removed} 个孤立原件`]
    if (res.kept) parts.push(`${res.kept} 个已有引用，已保留`)
    if (res.skipped) parts.push(`${res.skipped} 个已变化或校验异常，已跳过`)
    if (res.failed.length) parts.push(`${res.failed.length} 个清理不完整，请重新检查`)
    if (res.cacheFailures) parts.push(`${res.cacheFailures} 个缩略图未清理`)
    cleanupFailed.value = Boolean(res.failed.length || res.cacheFailures)
    cleanupMessage.value = parts.join('。') + '。'
    cancelPurge()
    await refresh()
    if (usageOpen.value) await readUsage()
    if (auditOpen.value && audit.value?.report) await restartAudit()
  } catch (err) {
    cleanupFailed.value = true; cleanupMessage.value = toUserMessage(err)
    cancelPurge()
  } finally { cleanupBusy.value = '' }
}

onMounted(() => {
  refreshTags()
  refresh()
})
</script>

<template>
  <aside class="designer-panel asset-library" data-testid="asset-library">
    <h3>素材库 <span>{{ total }}</span></h3>

    <div class="asset-actions">
      <button data-testid="asset-import" :disabled="loading" @click="importDialog">＋ 导入图片</button>
      <button data-testid="asset-audit" :aria-expanded="auditOpen" @click="toggleAudit">{{ auditOpen ? '收起素材整理' : '素材整理' }}</button>
      <button data-testid="asset-reset-filter" v-if="hasFilters" @click="() => { query=''; activeTags=[]; favoriteOnly=false; includeArchived=false; resetPage(); refresh() }">清除筛选</button>
      <button class="asset-open-folder" data-testid="asset-open-folder" :disabled="loading" title="在系统文件管理器里打开素材库原件所在的文件夹" @click="openFolder">打开素材库文件夹</button>
    </div>

    <div v-if="auditOpen" class="asset-usage" data-testid="asset-audit-panel">
      <strong>素材整理</strong>
      <p>启动时自动清理可再生的旧缓存，素材原件会保留。</p>
      <p v-if="audit?.maintenance?.phase === 'running'" role="status">正在整理旧缩略图缓存…</p>
      <p v-else-if="audit?.maintenance?.phase === 'completed'">本次启动已删除 {{ audit.maintenance.removed }} 个旧缩略图缓存，实际释放 {{ formatBytes(audit.maintenance.bytes) }}<span v-if="audit.maintenance.skipped || audit.maintenance.failed">；跳过 {{ audit.maintenance.skipped }}，失败 {{ audit.maintenance.failed }}</span>。</p>
      <p v-else-if="audit?.maintenance?.phase === 'skipped'">本次启动未整理缓存：{{ audit.maintenance.reason }}。</p>
      <p v-if="!audit || audit.phase === 'idle'">尚未开始扫描。</p>
      <p v-else-if="['starting', 'enumerating', 'checking', 'references'].includes(audit.phase)" role="status">正在后台检查素材… <span v-if="audit.phase === 'checking'">已核验 {{ audit.checked }} 份</span><span v-else-if="audit.files">已找到 {{ audit.files }} 份</span> <button @click="cancelAudit">取消检查</button></p>
      <p v-else-if="audit.phase === 'canceled'">扫描已取消。</p>
      <p v-else-if="audit.phase === 'failed'" class="asset-error">{{ audit.reason }}</p>
      <template v-else-if="audit.report">
        <p>{{ audit.report.complete ? '素材检查已完成。' : '素材检查未完成，请查看异常。' }}发现 {{ audit.report.groupCount }} 组相同内容，可能被不同用途共用。</p>
        <p v-if="audit.report.missingReferences">{{ audit.report.missingReferences }} 个被引用的素材在本次扫描中未找到，请检查原件。</p>
        <details class="asset-maintenance-details" data-testid="asset-audit-details">
        <summary>查看检查详情</summary>
        <p>{{ new Date(audit.report.completedAt).toLocaleString() }} · {{ audit.report.fullCheck ? '完整检查' : '启动快速检查' }}，已校验 {{ audit.report.checked }} 份原件内容。原件文件 {{ audit.report.files }} 份 · 大小合计 {{ formatBytes(audit.report.bytes) }}；跨池相同内容 {{ audit.report.groupCount }} 组 · 理论重复文件大小 {{ formatBytes(audit.report.theoreticalBytes) }}。</p>
        <p>结果是扫描时的快照；打印归档照片为独立副本，未保存草稿与快照中的内嵌图片未逐项核实，不能作为清理依据。</p>
        <p>本次未发现已保存的已知引用：{{ audit.report.noKnownReferences }} 项（仅供核查，不能据此清理）。</p>
        <div v-for="group in audit.report.groups.items" :key="group.hash" class="asset-usage-row"><b>{{ group.hash.slice(0, 12) }}…</b> · {{ group.copies.map(copy => `${copy.pool} ${formatBytes(copy.bytes)}`).join(' / ') }}</div>
        <div v-if="audit.report.groups.pages > 1"><button :disabled="audit.report.groups.page <= 1" @click="changeAuditPage('groupsPage', audit.report.groups.page - 1)">上一页</button> 重复组 {{ audit.report.groups.page }}/{{ audit.report.groups.pages }} <button :disabled="audit.report.groups.page >= audit.report.groups.pages" @click="changeAuditPage('groupsPage', audit.report.groups.page + 1)">下一页</button></div>
        <details><summary>查看素材及已知引用（{{ audit.report.assets.total }}）</summary>
          <div v-for="asset in audit.report.assets.items" :key="asset.hash" class="asset-usage-row"><b>{{ asset.hash.slice(0, 12) }}…</b> · {{ asset.copies.map(copy => copy.pool).join(' / ') }}<br>{{ asset.references.length ? asset.references.map(ref => `${ref.type}${ref.name ? '：' + ref.name : ''}`).join('；') : '未发现已保存的已知引用，不代表可以清理' }}</div>
          <div v-if="audit.report.assets.pages > 1"><button :disabled="audit.report.assets.page <= 1" @click="changeAuditPage('assetsPage', audit.report.assets.page - 1)">上一页</button> {{ audit.report.assets.page }}/{{ audit.report.assets.pages }} <button :disabled="audit.report.assets.page >= audit.report.assets.pages" @click="changeAuditPage('assetsPage', audit.report.assets.page + 1)">下一页</button></div>
        </details>
        <div v-for="(issue, index) in audit.report.issues.items" :key="index" class="asset-usage-row">{{ issue.pool }} {{ issue.hash ? issue.hash.slice(0, 12) + '…' : '' }}：{{ issue.reason }}</div>
        <div v-if="audit.report.issues.pages > 1"><button :disabled="audit.report.issues.page <= 1" @click="changeAuditPage('issuesPage', audit.report.issues.page - 1)">上一页</button> 异常 {{ audit.report.issues.page }}/{{ audit.report.issues.pages }} <button :disabled="audit.report.issues.page >= audit.report.issues.pages" @click="changeAuditPage('issuesPage', audit.report.issues.page + 1)">下一页</button></div>
        </details>
      </template>
      <details class="asset-maintenance-details" data-testid="asset-maintenance-tools">
        <summary>更多整理操作</summary>
        <div class="maintenance-actions">
          <button v-if="!audit || !['starting', 'enumerating', 'checking', 'references'].includes(audit.phase)" data-testid="asset-audit-restart" :disabled="!!cleanupBusy" @click="restartAudit">完整检查</button>
          <button data-testid="asset-usage" :disabled="loading || usageBusy || !!cleanupBusy" @click="toggleUsage">{{ usageBusy ? '正在盘点…' : usageOpen ? '收起空间用量' : '查看空间用量' }}</button>
          <button class="maintenance-danger" data-testid="asset-cleanup" :disabled="loading || usageBusy || !!cleanupBusy || !!orphans.length" title="扫描并清理不被任何工程或素材库引用的孤立原件" @click="scanOrphans">清理未引用原件</button>
          <button :disabled="!!cleanupBusy" @click="trashNav.request++">原件回收站</button>
        </div>
        <p v-if="cleanupBusy" role="status">{{ cleanupBusy }}</p>
        <p v-if="cleanupMessage" :class="{ 'asset-error': cleanupFailed }" :role="cleanupFailed ? 'alert' : 'status'">{{ cleanupMessage }}</p>
        <div v-if="orphans.length" class="asset-purge" data-testid="asset-purge">
          <p>共 {{ orphans.length }} 个未引用原件。<button :disabled="!!cleanupBusy" @click="selectOrphans(selection.size !== orphans.length)">{{ selection.size === orphans.length ? '清空选择' : '全部选中' }}</button></p>
          <label v-for="item in visibleOrphans" :key="item.hash" class="orphan-item">
            <input v-model="selection" type="checkbox" :value="item.hash" :disabled="!!cleanupBusy">
            <span>{{ item.name }} · {{ formatBytes(item.bytes) }}<br>{{ pools[item.pool] }} · {{ item.hash.slice(0, 12) }}…</span>
          </label>
          <p v-if="orphanPages > 1">
            <button :disabled="orphanPage === 1" @click="orphanPage--">上一页</button>
            {{ orphanPage }} / {{ orphanPages }}
            <button :disabled="orphanPage === orphanPages" @click="orphanPage++">下一页</button>
          </p>
          <p>将 {{ selection.size }} 个原件移入回收站，共 {{ formatBytes(selectedBytes) }}。<b>永久删除后才释放原件空间。</b></p>
          <div class="asset-purge-actions">
            <button data-testid="asset-purge-confirm" :disabled="!!cleanupBusy || !selection.size" @click="confirmPurge">确认清理</button>
            <button data-testid="asset-purge-cancel" :disabled="!!cleanupBusy" @click="cancelPurge">取消</button>
          </div>
        </div>
        <div v-if="usageOpen && usage" class="asset-usage-row" data-testid="asset-usage-panel">
          <strong>本机资源占用</strong>
          <p>原件去重后 {{ usage.uniqueOriginals }} 份，含副本占用 {{ formatBytes(usage.originalBytes) }}；缩略图 {{ formatBytes(usage.thumbnailBytes) }}；原件回收站 {{ formatBytes(usage.trashBytes) }}；打印归档 {{ formatBytes(usage.archiveBytes) }}；导入暂存 {{ formatBytes(usage.stagingBytes) }}</p>
          <p>可检查的孤立原件 {{ usage.orphanCount }} 份 · {{ formatBytes(usage.orphanBytes) }}（清理前会再次核对引用）</p>
          <div v-for="item in usage.datasets" :key="item.datasetId" class="asset-usage-row">
            <b>{{ item.name }}</b> · 照片 {{ item.photoCount }} 张 · 匹配 {{ item.matchedPeople }}/{{ item.rowCount }} 人<br>
            逻辑占用 {{ formatBytes(item.logicalBytes) }} · 独占 {{ formatBytes(item.exclusiveBytes) }} · 共享 {{ formatBytes(item.sharedBytes) }}
          </div>
        </div>
      </details>
    </div>

    <input
      class="asset-search"
      data-testid="asset-search"
      type="search"
      placeholder="搜名称 / 标签"
      v-model="query"
      @input="onSearch"
    />

    <div class="asset-filters" v-if="allTags.length || true">
      <button class="chip" :class="{ on: category === 'design' }" data-testid="asset-category-design" @click="selectCategory('design')">设计素材</button>
      <button class="chip" :class="{ on: category === 'photo' }" data-testid="asset-category-photo" @click="selectCategory('photo')">名单照片</button>
      <button class="chip" :class="{ on: favoriteOnly }" data-testid="asset-fav-filter" @click="toggleFavorite">★ 收藏</button>
      <button class="chip" :class="{ on: includeArchived }" data-testid="asset-archived-filter" @click="toggleArchived">含归档</button>
      <button
        v-for="t in allTags"
        :key="t.tag"
        class="chip"
        :class="{ on: activeTags.includes(t.tag) }"
        :data-testid="`asset-tag-${t.tag}`"
        :title="`${t.count} 个素材`"
        @click="toggleTag(t.tag)"
      >{{ t.tag }}</button>
    </div>

    <p v-if="error" class="asset-error" data-testid="asset-error">{{ error }}</p>
    <p v-if="loading" class="muted">读取素材库中…</p>
    <p v-else-if="!items.length" class="muted">还没有素材。点「导入图片」收常用图；工程里粘贴的图在图层行上点「＋」即可加入。</p>

    <div class="asset-list" v-else>
      <div
        v-for="item in items"
        :key="item.assetId"
        class="asset-card"
        :class="{ archived: !!item.archivedAt }"
        :data-testid="`asset-card-${item.assetId}`"
        @click="pick(item)"
      >
        <div class="asset-thumb">
          <img
            v-if="thumbUrl(item)"
            :src="thumbUrl(item)"
            :alt="item.displayName"
            loading="lazy"
            @error="onThumbError(item)"
          />
          <span v-else class="asset-thumb-ph">图</span>
        </div>
        <div class="asset-meta">
          <b class="asset-name" :title="item.displayName">{{ item.displayName }}</b>
          <small class="asset-tags" v-if="item.tags?.length">{{ item.tags.join('、') }}</small>
          <small class="asset-sub" v-if="item.archivedAt">已归档</small>
        </div>
        <div class="asset-card-actions" @click.stop>
          <button class="icon-button" :class="{ on: item.favorite }" :data-testid="`asset-fav-${item.assetId}`" :title="item.favorite ? '取消收藏' : '收藏'" @click="toggleFavoriteItem(item)">{{ item.favorite ? '★' : '☆' }}</button>
          <button class="icon-button" :data-testid="`asset-edit-${item.assetId}`" title="改名 / 改标签" @click="startEdit(item)">✎</button>
          <button class="icon-button" v-if="!item.archivedAt" :data-testid="`asset-archive-${item.assetId}`" title="归档（隐藏，不删原件）" @click="archiveItem(item)">⊘</button>
          <button class="icon-button" v-else :data-testid="`asset-restore-${item.assetId}`" title="恢复显示" @click="restoreItem(item)">↺</button>
        </div>

        <div class="asset-edit" v-if="editing.id === item.assetId" @click.stop>
          <label>名称<input data-testid="asset-edit-name" v-model="editing.name" maxlength="80" /></label>
          <label>标签<input data-testid="asset-edit-tags" v-model="editing.tags" placeholder="用、或空格分隔" /></label>
          <div class="asset-edit-actions">
            <button data-testid="asset-edit-save" @click="saveEdit(item)">保存</button>
            <button @click="cancelEdit">取消</button>
          </div>
        </div>
      </div>
    </div>

    <div class="asset-pager" v-if="totalPages > 1">
      <button :disabled="page <= 1" data-testid="asset-prev" @click="prevPage">上一页</button>
      <span class="muted">{{ page }} / {{ totalPages }}</span>
      <button :disabled="page >= totalPages" data-testid="asset-next" @click="nextPage">下一页</button>
    </div>

    <!-- 原件已被删除：告诉用户发生了什么，列表里对应的条目已经不渲染了 -->
    <div v-if="missingNotice.length" class="asset-missing-mask" @click.self="dismissMissing">
      <div class="asset-missing-box" role="alertdialog" aria-labelledby="asset-missing-title" data-testid="asset-missing-dialog">
        <h4 id="asset-missing-title" class="asset-missing-title">素材文件已被删除</h4>
        <p class="asset-missing-lead">
          以下素材的原文件已不在磁盘上，无法再插入画布，已从列表中隐藏：
        </p>
        <ul class="asset-missing-list">
          <li v-for="m in missingNotice" :key="m.assetId">{{ m.displayName }}</li>
        </ul>
        <p class="asset-missing-hint">如需继续使用，请重新导入这些图片。</p>
        <div class="asset-missing-actions">
          <button data-testid="asset-missing-ok" @click="dismissMissing">知道了</button>
        </div>
      </div>
    </div>

  </aside>
</template>

<style scoped>
.asset-library { display: flex; flex-direction: column; gap: 8px; }
.asset-actions { display: flex; gap: 7px; flex-wrap: wrap; }
.asset-actions button { flex: 1; font-size: 12px; padding: 7px 4px; }
/* 「打开素材库文件夹」独占一行全宽：256px 侧栏里 4 个按钮并排会把文字挤成两行 */
.asset-actions .asset-open-folder { flex: 1 1 100%; }
.asset-search { width: 100%; padding: 7px 9px; border: 1px solid var(--line); border-radius: 6px; background: var(--paper); color: var(--ink); font-size: 13px; }
.asset-filters { display: flex; flex-wrap: wrap; gap: 5px; }
.chip { font-size: 11px; padding: 4px 8px; border: 1px solid var(--line); border-radius: 999px; background: var(--paper); color: var(--ink-2); cursor: pointer; }
.chip.on { border-color: var(--cinnabar); color: var(--accent-ink); background: var(--paper-card); }
.asset-error { color: var(--danger); font-size: 11px; }
.asset-purge { border: 1px solid var(--warn-line); background: var(--warn-soft); border-radius: 7px; padding: 9px; }
.asset-purge p { font-size: 11px; line-height: 1.6; margin: 0 0 8px; color: var(--ink-2); }
.orphan-item { display: flex; align-items: center; gap: 5px; padding: 5px 0; overflow-wrap: anywhere; cursor: pointer; border-top: 1px solid var(--line); }
.orphan-item input { flex: none; width: 14px; height: 14px; }
.asset-purge-actions { display: flex; gap: 7px; }
.asset-purge-actions button { flex: 1; font-size: 12px; padding: 6px; }
.asset-purge-actions button:first-child { border-color: var(--warn); color: var(--warn); background: var(--paper-card); }
.asset-list { display: flex; flex-direction: column; gap: 7px; max-height: calc(100vh - 360px); overflow: auto; }
.asset-usage{padding:9px;margin:8px 0;border:1px solid var(--line);border-radius:7px;background:var(--paper);font-size:11px;line-height:1.6;max-height:230px;overflow:auto}
.asset-usage p{margin:5px 0;color:var(--stone)}
.asset-usage p.asset-error { color: var(--danger); }
.asset-usage-row{padding:5px 0;border-top:1px solid var(--line)}
.asset-maintenance-details { margin-top: 9px; border-top: 1px solid var(--line); padding-top: 7px; }
.asset-maintenance-details summary { cursor: pointer; color: var(--accent-ink); font-weight: 600; }
.maintenance-actions { display: flex; flex-wrap: wrap; gap: 6px; margin: 8px 0; }
.maintenance-actions button { font-size: 11px; }
.maintenance-actions .maintenance-danger { color: var(--danger); }
.asset-card { display: grid; grid-template-columns: 46px 1fr auto; grid-template-areas: 'thumb meta actions' 'edit edit edit'; gap: 6px 8px; align-items: center; padding: 7px; border: 1px solid var(--line); border-radius: 7px; background: var(--paper); cursor: pointer; }
.asset-card.archived { opacity: 0.6; }
.asset-thumb { grid-area: thumb; width: 46px; height: 46px; border-radius: 5px; overflow: hidden; background: var(--paper-card); display: flex; align-items: center; justify-content: center; }
.asset-thumb img { width: 100%; height: 100%; object-fit: cover; }
.asset-thumb-ph { color: var(--stone); font-size: 16px; }
.asset-meta { grid-area: meta; min-width: 0; }
.asset-name { display: block; font-size: 12px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.asset-tags { display: block; font-size: 10px; color: var(--stone); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.asset-sub { display: block; font-size: 10px; color: var(--warn); }
/* 行内操作按钮 hover 才显示：平时只留缩略图 + 名称，降噪；归档件常显（要能看到「恢复」） */
.asset-card-actions { grid-area: actions; display: flex; gap: 2px; opacity: 0; transition: opacity 0.12s; }
.asset-card:hover .asset-card-actions,
.asset-card:focus-within .asset-card-actions,
.asset-card.archived .asset-card-actions { opacity: 1; }
.asset-card-actions .icon-button.on { color: var(--accent-ink); }
.asset-edit { grid-area: edit; display: flex; flex-direction: column; gap: 5px; border-top: 1px solid var(--line); padding-top: 7px; }
.asset-edit label { display: flex; flex-direction: column; font-size: 10px; color: var(--stone); gap: 2px; }
.asset-edit input { padding: 5px 7px; border: 1px solid var(--line); border-radius: 5px; background: var(--paper); color: var(--ink); font-size: 12px; }
.asset-edit-actions { display: flex; gap: 6px; }
.asset-edit-actions button { flex: 1; font-size: 11px; padding: 5px; }
.asset-pager { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.asset-pager button { font-size: 11px; padding: 5px 9px; }
/* 「原件已被删除」提示弹窗（与 ConfirmDialog 同调的宣纸墨韵）。
   整体下移到画布工具栏那一行（撤销 / 重做 / 上移 / 下移 / 置顶 / 置底）下方：原本垂直居中，
   窗口一矮（≲720px）弹窗顶部就压到那排按钮上。给遮罩留出上方 216px 再居中 ⇒ 顶部始终 ≥216px
   （工具栏底 ≈211px）；弹窗比可用空间还高时改为滚动，也不会顶到按钮上。 */
.asset-missing-mask { position: fixed; inset: 0; background: rgba(30, 26, 20, 0.45); display: flex; align-items: center; justify-content: center; padding: 216px 20px 24px; overflow: auto; z-index: 120; }
.asset-missing-box { width: 380px; max-width: calc(100vw - 40px); background: var(--paper-card); border: 1px solid var(--line-strong); border-radius: 10px; padding: 18px 20px; box-shadow: 0 8px 28px rgba(30, 26, 20, 0.18); }
.asset-missing-title { margin: 0 0 8px; font-size: 15px; color: var(--danger); }
.asset-missing-lead { margin: 0 0 8px; font-size: 13px; line-height: 1.7; color: var(--ink-2); }
.asset-missing-list { margin: 0 0 8px; padding-left: 18px; max-height: 180px; overflow: auto; font-size: 12px; line-height: 1.8; color: var(--ink); }
.asset-missing-hint { margin: 0 0 14px; font-size: 12px; color: var(--stone); }
.asset-missing-actions { display: flex; justify-content: flex-end; }
.asset-missing-actions button { padding: 6px 16px; font-size: 13px; border: 1px solid var(--line-strong); border-radius: 6px; background: transparent; color: var(--ink); cursor: pointer; }
.asset-missing-actions button:hover { background: var(--cinnabar-soft); }
</style>
