<script setup>
import { ref, shallowRef, computed, watch, onMounted, onBeforeUnmount, defineAsyncComponent, h, nextTick } from 'vue'
import DatasetView from './views/DatasetView.vue'
import AppIcon from './components/AppIcon.vue'
import BrandLogo from './components/BrandLogo.vue'
import FeedbackNotice from './components/FeedbackNotice.vue'
import { ACCENT_PRESETS, readAccentPreference, saveAccentPreference, resolveAccent, accentVariables } from './lib/accent.js'
import { toUserMessage } from '../electron/user-error.cjs'
import { cellNav } from './lib/cell-nav.js'
import { displayedDatasetId } from './lib/active-dataset.js'
import { designerNav } from './lib/designer-nav.js'
import { photoNav } from './lib/photo-nav.js'

// 首屏只加载数据页。保留各视图的组件名，让 KeepAlive 继续缓存编辑现场。
function lazyView(loader) {
  return defineAsyncComponent({
    loader,
    loadingComponent: () => h('p', { role: 'status' }, '正在加载…'),
    errorComponent: () => h('p', { role: 'alert' }, '页面加载失败，请保存当前工作后重新启动批印坊。'),
    onError(_error, retry, fail, attempts) { attempts === 1 ? retry() : fail() },
  })
}
const PhotoLibraryView = lazyView(() => import('./views/PhotoLibraryView.vue'))
const TemplateView = lazyView(() => import('./views/TemplateView.vue'))
const BackgroundDesignerView = lazyView(() => import('./views/BackgroundDesignerView.vue'))
const PrintCenterView = lazyView(() => import('./views/PrintCenterView.vue'))
const GuideDialog = lazyView(() => import('./components/GuideDialog.vue'))
const ProjectDialog = lazyView(() => import('./components/ProjectDialog.vue'))

const TABS = [
  { id: 'dataset', label: '数据', hint: '导入名单' },
  { id: 'photos', label: '变量照片', hint: '管理人像与名单关联' },
  { id: 'designer', label: '底图制作', hint: '编辑图片与图层' },
  { id: 'template', label: '模板', hint: '设计版式' },
  { id: 'print', label: '打印中心', hint: '批量出片' },
]

const activeTab = ref('dataset')
const env = ref(null)
const theme = ref('light')

// 顶栏动作直接驱动各页暴露的方法，页面内不再重复一行按钮。
const datasetRef = ref(null)
const templateRef = ref(null)
const printRef = ref(null)
const workspace = ref(null)
const lastProject = ref('')
const projectPhotoRequest = shallowRef(null), photoRef = ref(null)
watch(activeTab, tab => { if (tab !== 'photos') projectPhotoRequest.value = null })
const sceneRequest = shallowRef(null)
async function openWorkspace(options = {}) {
  if (datasetRef.value && !await datasetRef.value.prepareLeave()) return
  workspace.value = { projectId:lastProject.value, ...options }
}
async function importForScene(templateId) {
  workspace.value = null
  await navigateTo('dataset')
  await nextTick()
  if (activeTab.value === 'dataset') datasetRef.value?.startImportForScene(templateId)
}
async function applyScene(request) {
  workspace.value = null
  await navigateTo('template')
  if (activeTab.value === 'template' && !outputDraft.value) sceneRequest.value = request
}
// 首次进入模板页需要等待异步组件。切走时丢弃未消费的请求。
watch([templateRef, sceneRequest, activeTab], ([view, request, tab]) => {
  if (!request) return
  if (tab === 'template' && !view) return
  sceneRequest.value = null
  if (tab === 'template' && !outputDraft.value) view.openBuiltin(request.templateId, request.datasetId)
}, { flush:'post' })
async function previewTask(request) {
  workspace.value = null
  if (request.projectPhoto) {
    projectPhotoRequest.value = { ...request, key:Date.now() }
    await navigateTo('photos')
    if (activeTab.value !== 'photos') projectPhotoRequest.value = null
    return
  }
  if (activeTab.value === 'print') return printRef.value?.openProjectTask(request)
  await navigateTo('print', request)
}
// 打印中心的临时编辑器与普通模板页分别缓存，创建副本时保留用户尚未保存的排版。
const outputDraft = shallowRef(null)
const draftResult = shallowRef(null)
const previewRequest = shallowRef(null)
function editOutputTemplate(request) {
  outputDraft.value = request
  activeTab.value = 'template'
}
function finishOutputTemplate(templateId) {
  const { kind, sourceId, datasetId } = outputDraft.value
  draftResult.value = { kind, sourceId, datasetId, templateId }
  outputDraft.value = null
  activeTab.value = 'print'
}
let tabChangePending = false
// 只有从数据页点顶栏进入打印中心时才带入表格。补录返回、示例和显式保存预览各自保留原目标。
function navigateFromHeader(tab) {
  const id = activeTab.value === 'dataset' && tab === 'print' && !datasetRef.value?.importing && displayedDatasetId.value
  return navigateTo(tab, id ? { datasetId:id } : null)
}

async function navigateTo(tab, preview = null) {
  if (tab === activeTab.value || tabChangePending) return
  tabChangePending = true
  try {
    if (activeTab.value === 'dataset' && datasetRef.value && !(await datasetRef.value.prepareLeave())) return
    previewRequest.value = preview
    activeTab.value = tab
  } finally { tabChangePending = false }
}

// ── 配色：六个预设 + 自选强调色，写进 :root 的强调色变量 ──────────────
const accentPreference = ref(readAccentPreference())
const accentOpen = ref(false)
const accentPicker = ref(null)
const accentTrigger = ref(null)
// 帮助下拉：与配色下拉同一套开合规则（点外部、Esc 关），但各自独立不互相关。
const helpOpen = ref(false)
const helpPicker = ref(null)
const helpTrigger = ref(null)
const accentSaveError = ref('')
const accentColor = computed(() => resolveAccent(accentPreference.value))
function onAccentPointer(event) {
  if (accentOpen.value && !accentPicker.value?.contains(event.target)) accentOpen.value = false
  if (helpOpen.value && !helpPicker.value?.contains(event.target)) helpOpen.value = false
}
function onAccentKey(event) {
  if (event.key !== 'Escape') return
  if (accentOpen.value) { accentOpen.value = false; event.stopPropagation(); accentTrigger.value?.focus() }
  else if (helpOpen.value) { helpOpen.value = false; event.stopPropagation(); helpTrigger.value?.focus() }
}
onMounted(() => { document.addEventListener('pointerdown', onAccentPointer); document.addEventListener('keydown', onAccentKey) })
onBeforeUnmount(() => { document.removeEventListener('pointerdown', onAccentPointer); document.removeEventListener('keydown', onAccentKey) })

function applyAccent(next = accentPreference.value) {
  const vars = accentVariables(next)
  const root = document.documentElement.style
  for (const [name, value] of Object.entries(vars)) root.setProperty(name, value)
}

function chooseAccent(id, color) {
  accentPreference.value = { accentId: id, customColor: color ?? accentPreference.value.customColor }
  applyAccent()
  accentSaveError.value = saveAccentPreference(accentPreference.value) ? '' : '配色未能保存，重启后可能恢复默认。'
}
applyAccent()

watch(() => designerNav.request, (request) => { if (request) activeTab.value = 'designer' })
watch(() => designerNav.result, (result) => { if (result) activeTab.value = result.origin === 'print' ? 'print' : 'template' })
watch(() => photoNav.request, request => { if (request) activeTab.value = 'photos' })
watch(() => photoNav.result, result => { if (result?.origin === 'print') activeTab.value = 'print' })

// 去补录直达：打印中心校验弹窗点单元格 → 切到数据页（DatasetView 自行消费 cellNav.req）
watch(cellNav, (r) => {
  if (r && r.req) activeTab.value = 'dataset'
})

// 数据目录自定义：迁移结果与重启确认
const dataDirError = ref('')
import AssetTrashCenter from './components/AssetTrashCenter.vue'
import BackupDialog from './components/BackupDialog.vue'
const showBackup = ref(false)
const showRestart = ref(false)
const pendingReset = ref(false)

async function onChangeDataDir() {
  dataDirError.value = ''
  try {
    const r = await window.printpress.changeDataDir()
    if (r.canceled) return
    pendingReset.value = false
    showRestart.value = true
  } catch (err) {
    dataDirError.value = toUserMessage(err)
  }
}

async function onResetDataDir() {
  dataDirError.value = ''
  try {
    await window.printpress.resetDataDir()
    pendingReset.value = true
    showRestart.value = true
  } catch (err) {
    dataDirError.value = toUserMessage(err)
  }
}

async function onRelaunch() {
  try { await window.printpress.relaunchApp() } catch { /* 交给用户手动重启 */ }
}

async function onOpenDataDir() {
  dataDirError.value = ''
  try { await window.printpress.openDataDir() } catch (err) {
    dataDirError.value = toUserMessage(err)
  }
}

// 首启三步引导
const showOnboarding = ref(false)
const onboardStep = ref(0)
const demoAvailable = ref(false)
const previewDemo = ref(false)
const ONBOARD_STEPS = [
  { title: '第一步 · 导入名单', desc: '在「数据」页导入 Excel 或 CSV，给姓名、奖项等需要打印的列开启「印」。' },
  { title: '第二步 · 设计模板', desc: '在「模板」页选择内置版式，另存为常用模板。拖动姓名等字段，就能调整它们在纸上的位置。' },
  { title: '第三步 · 批量出片', desc: '在「打印中心」选择模板，点「更换数据集」关联自己的名单。核对预览和出片预检结果后，再导出 PDF 或打印。' },
]

function applyTheme(t) {
  theme.value = t
  document.documentElement.dataset.theme = t === 'dark' ? 'dark' : ''
}

let themeChanged = false
function toggleTheme() {
  themeChanged = true
  const next = theme.value === 'dark' ? 'light' : 'dark'
  applyTheme(next)
  persistSettings({ theme: next })
}

// 连续切换主题和关闭引导时按操作顺序合并，避免两次读取同一旧值后相互覆盖。
let pendingSettings = Promise.resolve()
function persistSettings(patch) {
  pendingSettings = pendingSettings.then(async () => {
    const cur = await window.printpress.loadData('settings') || {}
    // license 为对外产品化预留的授权字段位，当前仅占位
    await window.printpress.saveData('settings', {
      ...cur, license: cur.license || null, ...patch,
    })
  }).catch(() => { accentSaveError.value = '设置未能保存，重启后可能恢复默认。' })
  return pendingSettings
}

function nextOnboardStep() {
  if (onboardStep.value < ONBOARD_STEPS.length - 1) {
    onboardStep.value++
  } else {
    showOnboarding.value = false
    persistSettings({ onboarded: true })
  }
}

function skipOnboarding() {
  showOnboarding.value = false
  persistSettings({ onboarded: true })
}

async function openDemo() {
  previewDemo.value = true
  skipOnboarding()
  await navigateTo('print')
  if (activeTab.value !== 'print') previewDemo.value = false
}

// 版本与更新：meta 来自主进程（URL 单一权威源在 electron/version-check.cjs）；
// 启动自动检测结果经 onUpdateAvailable 推送；「关于」里可手动检查（卡点可见）
const meta = ref(null)
const updateInfo = ref(null)
const showAbout = ref(false)
const showGuide = ref(false)
const checkState = ref('') // '' | checking | newer | current | unavailable
const foundVersion = ref('')

/**
 * 应用内更新（下载 + 安装）的实时状态，由主进程推送。
 *
 * 为什么需要它：早先「检查更新」只做轻量信标检测（version-check 读 latest.json），
 * 命中新版只画一个红徽标，**没有任何路径能开始下载**；真下载只发生在启动那一次。
 * 于是用户点完按钮看到「发现新版本」却什么都不动，看起来就像功能坏了。
 * 现在按钮会真正调 startUpdate()，并按下面的阶段如实显示进度与失败原因——
 * 失败再也不能只进 console（打包态没有控制台，等于把失败藏起来）。
 */
const updateState = ref({ phase: 'idle' })
const updateBusy = ref(false)
const updateMsg = ref('')
let dismissedUpdateVersion = ''

function applyUpdateState(s) {
  if (!s || (s.at || 0) < (updateState.value.at || 0)) return
  updateState.value = s
  if (s.info && s.info.version !== dismissedUpdateVersion) updateInfo.value = s.info
  if (s.phase === 'none') updateInfo.value = null
}

function dismissUpdate() {
  dismissedUpdateVersion = updateInfo.value?.version || ''
  updateInfo.value = null
}

const updatePhase = computed(() => (updateState.value && updateState.value.phase) || 'idle')

const updatePhaseText = computed(() => {
  const s = updateState.value || {}
  switch (s.phase) {
    case 'checking': return '正在检测更新…'
    case 'available': return `发现新版本 v${s.version || ''}，准备下载`
    case 'downloading': return `正在后台下载 ${s.percent || 0}%`
    case 'downloaded': return `v${s.version || ''} 已下载完成，重启即可安装`
    case 'none': return '已是最新'
    default: return ''
  }
})

/** 有话说时才占一行：正在检测 / 有新版本 / 下载中 / 已下载 / 失败 / 不支持应用内更新 */
const updateRowVisible = computed(() => {
  const p = updatePhase.value
  return p === 'checking' || p === 'available' || p === 'downloading' || p === 'downloaded'
    || p === 'error' || Boolean(updateMsg.value)
})

async function onCheckUpdate() {
  checkState.value = 'checking'
  updateMsg.value = ''
  try {
    const r = await window.printpress.checkUpdate()
    if (r.state) applyUpdateState(r.state)
    if (r.status === 'newer') {
      foundVersion.value = r.info.version
      updateInfo.value = r.info
      checkState.value = 'newer'
      // 安装态检测已启动下载；仅开发态信标需要另行请求更新器。
      if (!r.state) await startRealUpdate()
    } else if (r.status === 'current') {
      checkState.value = 'current'
    } else {
      checkState.value = 'unavailable'
    }
  } catch {
    checkState.value = 'unavailable'
  }
}

/** 真正开始后台下载。拿不到更新器时说清原因（并保留「前往发布页」这条出路）。 */
async function startRealUpdate() {
  if (updateBusy.value) return
  updateBusy.value = true
  updateMsg.value = ''
  try {
    const r = (await window.printpress.startUpdate()) || {}
    if (r.state) applyUpdateState(r.state)
    if (!r.started) updateMsg.value = r.reason || '当前环境不支持应用内更新'
  } catch (err) {
    updateMsg.value = '无法启动更新：' + toUserMessage(err)
  } finally {
    updateBusy.value = false
  }
}

/** 下载完成后重启安装（由主进程 quitAndInstall） */
async function onInstallUpdate() {
  try {
    const r = (await window.printpress.installUpdate()) || {}
    if (!r.ok) updateMsg.value = r.reason || '现在还不能安装更新'
  } catch (err) {
    updateMsg.value = '安装失败：' + toUserMessage(err)
  }
}

// 系统缓存：大小查询 + 一键释放（显示与按钮二合一）
// cacheOk 区分「真的是 0」与「查询失败」：两者都让cacheSize=0，
// 但语义相反——失败时显示「已无可清理缓存」是把故障说成了成功。
const cacheSize = ref(0)
// 出片派生件（I-49）：不在 userDataDir 而在数据目录的 photo-out/，但同属可再生缓存。
// 单独记一份，按钮上把两块一起报——用户关心的是「能收回多少地方」，不是它在哪个目录。
const derivativeSize = ref(0)
const cacheOk = ref(true)
const clearingCache = ref(false)
const cacheMsg = ref('')      // 点击后的结果文案（含「下次启动清」的如实交代）
const cacheMsgFail = ref(false)

function fmtCacheSize(bytes) {
  if (!bytes || bytes < 1024) return '0 KB'
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** 按钮上显示的是「这一次能收回多少」：系统缓存 + 出片派生件 */
const reclaimableSize = computed(() => (cacheSize.value || 0) + (derivativeSize.value || 0))

function openAbout() {
  showAbout.value = true
  cacheMsg.value = ''
  refreshCacheInfo()
}

async function refreshCacheInfo() {
  try {
    const r = await window.printpress.getCacheInfo()
    cacheSize.value = r && r.size ? r.size : 0
    derivativeSize.value = r && r.derivatives && r.derivatives.bytes ? r.derivatives.bytes : 0
    cacheOk.value = true
  } catch {
    cacheSize.value = 0
    derivativeSize.value = 0
    cacheOk.value = false
  }
}

/**
 * 清理缓存。
 *
 * 运行中的 GPUCache / DawnCache 删不掉（Chromium 自己持有，EPERM），
 * 主进程会把它们排队到下次启动清。所以这里必须**把结果说出来**：
 * 以前主进程 `catch {}` 静默吞掉、界面又没有任何反馈，用户点了就是「没反应」。
 */
async function onClearCache() {
  if (clearingCache.value) return
  clearingCache.value = true
  cacheMsg.value = ''
  cacheMsgFail.value = false
  try {
    const r = (await window.printpress.clearCache()) || {}
    const parts = []
    // 不足 1KB 不单独报——Chromium 的 Cache 目录里常年只有几十字节的索引文件，
    // 报一句「已清理 0 KB」纯属噪音，真正要说的在下一句。
    if (r.freed >= 1024) parts.push(`已清理缓存 ${fmtCacheSize(r.freed)}`)
    const queued = Array.isArray(r.queued) ? r.queued : []
    if (queued.length) {
      const left = (r.failed || []).reduce((n, f) => n + (f.size || 0), 0)
      parts.push(`${fmtCacheSize(left)} 缓存正被系统占用，将在下次启动时清理`)
    }
    // 顺带回收「已删除工程的残留目录」：deleteDesign 只移索引、不删文件，
    // 这些目录会一直躺在 designs/ 下（没有别的入口能清）。
    // ⚠️ 与缓存不同：它们是**曾经的用户数据**，删了不可恢复 —— 所以结果必须逐项报出来，
    // 不能让它变成「点了个清理缓存，工程文件却悄悄没了」。
    try {
      const p = (await window.printpress.purgeOrphanDesigns()) || {}
      const n = Array.isArray(p.removed) ? p.removed.length : 0
      // 残留都是几百字节的小 JSON，不足 1KB 不报体积 —— 报「（0 KB）」纯属噪音
      if (n) parts.push(`清理了 ${n} 个已删除工程的残留${p.freed >= 1024 ? `（${fmtCacheSize(p.freed)}）` : ''}`)
      const skipped = Array.isArray(p.skipped) ? p.skipped.length : 0
      if (skipped) parts.push(`${skipped} 个工程残留被占用，未能清理`)
    } catch (err) {
      cacheMsgFail.value = true
      parts.push('工程残留清理失败：' + toUserMessage(err))
    }
    // 出片派生件（I-49）：内容寻址、可重建，删了下次出片会重新生成。
    // 正在出片时主进程会拒绝删并给出原因，这里照原话报出来。
    const d = r.derivatives || {}
    if (d.skipped) parts.push(d.reason)
    else if (d.count) parts.push(`清理了 ${d.count} 个出片派生件${d.bytes >= 1024 ? `（${fmtCacheSize(d.bytes)}）` : ''}`)
    if (d.failed) {
      cacheMsgFail.value = true
      parts.push(`${d.failed} 项出片缓存未能清理，文件可能被占用或无访问权限，请稍后重试`)
    }
    if (!parts.length) parts.push('已无可清理的缓存与残留')
    cacheMsg.value = parts.join('；')
    await refreshCacheInfo()
  } catch (err) {
    cacheMsgFail.value = true
    cacheMsg.value = '清理失败：' + toUserMessage(err)
  } finally {
    clearingCache.value = false
  }
}

onMounted(async () => {
  // 先订阅再发起任何异步请求，避免快速检测或命中下载缓存时漏掉状态。
  try { window.printpress.onUpdateState(applyUpdateState) } catch { /* 手动检查仍可用 */ }
  try {
    window.printpress.onUpdateAvailable((info) => { updateInfo.value = info })
  } catch { /* 手动检查仍可用 */ }
  try {
    meta.value = await window.printpress.getAppMeta()
    if (meta.value?.updateState) applyUpdateState(meta.value.updateState)
  } catch { /* 元信息失败不阻塞 */ }
  try {
    const settings = await window.printpress.loadData('settings') || {}
    if (!themeChanged) applyTheme(settings.theme === 'dark' ? 'dark' : 'light')
    demoAvailable.value = Boolean(settings.demoSeeded)
    if (!settings.onboarded) showOnboarding.value = true
  } catch { if (!themeChanged) applyTheme('light') }
  try {
    env.value = await window.printpress.getEnv()
  } catch (err) {
    env.value = { error: toUserMessage(err) }
  }
})
</script>

<template>
  <div class="app-shell">
    <header class="app-header">
      <div class="brand">
        <BrandLogo :size="34" />
        <span class="brand-seal">批印坊</span>
        <span class="brand-sub">本地智能批量制作</span>
      </div>
      <nav class="app-nav">
        <button
          v-for="tab in TABS"
          :key="tab.id"
          class="nav-item"
          :class="{ active: activeTab === tab.id }"
          @click="navigateFromHeader(tab.id)"
        >
          <span class="nav-label"><AppIcon :name="{ dataset: 'table', photos: 'portrait', designer: 'brush', template: 'layout', print: 'print' }[tab.id]" :size="16" /> {{ tab.label }}</span>
          <span class="nav-hint">{{ tab.hint }}</span>
        </button>
      </nav>
      <span class="tb-spacer"></span>
      <!-- 页面主操作提到顶栏：各页原来头行只有一个右侧按钮、左半片空着，白占一整行。
           放到这里与顶栏同行，页面内容就能从最顶开始。 -->
      <button class="theme-toggle header-action" data-testid="header-projects"
        :disabled="!!outputDraft || datasetRef?.importing || photoRef?.isBusy || (activeTab === 'print' && !printRef)"
        title="按场景选版，管理和复用项目" @click="openWorkspace()">
        <AppIcon name="folder" :size="16" />制作与项目
      </button>
      <button
        v-if="activeTab === 'dataset' && datasetRef"
        class="btn-primary header-action"
        :disabled="datasetRef.importing"
        @click="datasetRef.startImport()"
      ><AppIcon name="upload" :size="15" /> {{ datasetRef.importing ? '导入中…' : '导入表格' }}</button>
      <button
        v-if="activeTab === 'template' && templateRef && !outputDraft"
        class="btn-primary header-action"
        data-testid="header-new-template"
        @click="templateRef.newTemplate()"
      ><AppIcon name="add" :size="15" /> 新建模板</button>
      <div ref="accentPicker" class="accent-picker">
        <button
          ref="accentTrigger"
          class="theme-toggle accent-trigger"
          :aria-expanded="accentOpen"
          title="切换配色"
          @click="accentOpen = !accentOpen"
        ><i class="accent-dot" :style="{ background: accentColor }" aria-hidden="true"></i> 配色</button>
        <div v-if="accentOpen" class="accent-menu" role="group" aria-label="工作台配色">
          <button
            v-for="item in ACCENT_PRESETS"
            :key="item.id"
            class="accent-option"
            :class="{ active: accentPreference.accentId === item.id }"
            :aria-pressed="accentPreference.accentId === item.id"
            @click="chooseAccent(item.id); accentOpen = false"
          ><i class="accent-dot" :style="{ background: item.color }" aria-hidden="true"></i>{{ item.label }}</button>
          <label class="accent-custom">
            <span>自选</span>
            <input
              type="color"
              :value="accentColor"
              aria-label="自选强调色"
              @input="chooseAccent('custom', $event.target.value)"
            />
            <code>{{ accentColor.toUpperCase() }}</code>
          </label>
        </div>
      </div>
      <button class="theme-toggle" :title="theme === 'dark' ? '切换浅色' : '切换深色'" @click="toggleTheme">
        {{ theme === 'dark' ? '浅色' : '深色' }}
      </button>
      <!-- 说明与关于收纳进「帮助」：顶栏原来并排两枚同级按钮，占位与主操作同级，
           实际都是低频入口。收起后顶栏只留真正高频的三项。 -->
      <div ref="helpPicker" class="accent-picker">
        <button
          ref="helpTrigger"
          class="theme-toggle accent-trigger"
          data-testid="header-help"
          :aria-expanded="helpOpen"
          aria-haspopup="menu"
          title="帮助"
          @click="helpOpen = !helpOpen"
        ><AppIcon name="help" :size="15" /> 帮助</button>
        <div v-if="helpOpen" class="accent-menu" role="menu" aria-label="帮助">
          <button class="accent-option" role="menuitem" data-testid="header-guide" @click="showGuide = true; helpOpen = false">使用说明</button>
          <button class="accent-option" role="menuitem" data-testid="header-about" @click="openAbout(); helpOpen = false">关于批印坊</button>
        </div>
      </div>
    </header>

    <!-- 新版本横幅：启动检测到远程版本更大时出现。可一键更新（真下载 + 下载完成后重启安装），
         也可去发布页手动下载；下载进度与失败原因就地显示，不再「点了没反应」 -->
    <div v-if="updateInfo" class="update-bar">
      <span class="ub-text">
        新版本 <b>v{{ updateInfo.version }}</b> 已发布{{ updateInfo.notes ? '：' + updateInfo.notes : '' }}
      </span>
      <span v-if="updatePhase === 'error'" class="ub-state">更新失败：{{ updateState.message || '未知原因' }}</span>
      <span v-else-if="updatePhaseText" class="ub-state">{{ updatePhaseText }}</span>
      <span v-else-if="updateMsg" class="ub-state">{{ updateMsg }}</span>
      <button
        v-if="updatePhase === 'downloaded'"
        class="ub-action"
        @click="onInstallUpdate"
      >立即重启安装</button>
      <button
        v-else-if="updatePhase !== 'checking' && updatePhase !== 'available' && updatePhase !== 'downloading'"
        class="ub-action"
        :disabled="updateBusy"
        @click="startRealUpdate"
      >立即更新</button>
      <a
        class="ub-link"
        :href="updateInfo.url || (meta && meta.releasesUrl) || '#'"
        target="_blank"
      >前往发布页</a>
      <button class="ub-close" @click="dismissUpdate">知道了</button>
    </div>

    <main class="app-main">
      <FeedbackNotice class="header-error" :error="dataDirError" :message="accentSaveError" neutral
        @close="dataDirError ? dataDirError = '' : accentSaveError = ''" />
      <KeepAlive include="TemplateView,BackgroundDesignerView,PrintCenterView">
        <DatasetView v-if="activeTab === 'dataset'" ref="datasetRef" @return-to-print="navigateTo('print')"
          @scene-imported="openWorkspace($event)" />
        <PhotoLibraryView v-else-if="activeTab === 'photos'" ref="photoRef" :key="projectPhotoRequest?.key || 'photos'"
          :project-request="projectPhotoRequest" @navigate="activeTab = $event" />
        <TemplateView v-else-if="activeTab === 'template'" ref="templateRef" :key="outputDraft ? 'output-template' : 'template'"
          :output-draft="outputDraft" @finish-output="finishOutputTemplate" @preview="navigateTo('print', $event)" />
        <BackgroundDesignerView v-else-if="activeTab === 'designer'" />
        <PrintCenterView v-else ref="printRef" :pending-draft="outputDraft" :draft-result="draftResult" :preview-demo="previewDemo" @demo-read="previewDemo = false"
          :preview-request="previewRequest" @preview-read="previewRequest = null"
          @edit-template="editOutputTemplate" @result-read="draftResult = null" />
      </KeepAlive>
    </main>

    <ProjectDialog v-if="workspace" :initial="workspace" @close="workspace = null" @project="lastProject = $event"
      @import="importForScene" @apply="applyScene" @preview="previewTask" />

    <!-- 首启三步引导 -->
    <div v-if="showOnboarding" class="onboard-mask">
      <div class="onboard">
        <div class="onboard-dots">
          <span
            v-for="(s, i) in ONBOARD_STEPS"
            :key="i"
            class="dot"
            :class="{ active: i === onboardStep }"
          ></span>
        </div>
        <h3 class="onboard-title">{{ ONBOARD_STEPS[onboardStep].title }}</h3>
        <p class="onboard-desc">{{ ONBOARD_STEPS[onboardStep].desc }}</p>
        <p v-if="demoAvailable" class="onboard-note">在顶栏「制作与项目」从 5 套内置模板中选版并套用名单。预览示例不会打印或导出文件。</p>
        <div class="onboard-actions">
          <button class="onboard-skip" @click="skipOnboarding">跳过</button>
          <button v-if="demoAvailable" class="btn-ghost" data-testid="onboard-preview-demo" @click="openDemo">预览示例成品</button>
          <button class="onboard-next" @click="nextOnboardStep">
            {{ onboardStep < ONBOARD_STEPS.length - 1 ? '下一步' : '开始使用' }}
          </button>
        </div>
      </div>
    </div>

    <footer class="app-footer">
      <span v-if="env && env.dataDir" class="footer-meta">
        数据目录：{{ env.dataDir }}
        <span v-if="env.dataDirCustom" class="footer-badge">自定义</span>
      </span>
      <span v-else-if="env && env.error" class="footer-meta footer-error">IPC 未连通：{{ env.error }}</span>
      <span class="tb-spacer"></span>
      <span v-if="dataDirError" class="footer-error">{{ dataDirError }}</span>
      <AssetTrashCenter v-if="env?.dataDir && !showOnboarding" />
      <button v-if="env && env.dataDir" class="footer-btn" @click="showBackup = true">备份与恢复</button>
      <button v-if="env && env.dataDir" class="footer-btn" @click="onOpenDataDir">打开目录</button>
      <button v-if="env && env.dataDir" class="footer-btn" @click="onChangeDataDir">更改…</button>
      <button v-if="env && env.dataDirCustom" class="footer-btn" @click="onResetDataDir">恢复默认</button>
    </footer>

    <BackupDialog v-if="showBackup" @close="showBackup = false" />

    <!-- 关于：版本 / 检查更新 / 下载与反馈出口 -->
    <div v-if="showAbout" class="onboard-mask" @click.self="showAbout = false">
      <div class="onboard about">
        <h3 class="onboard-title">关于批印坊</h3>
        <p class="onboard-desc">本地离线批量打印工具 · 名单导入 → 模板设计 → 批量出片 → 留痕归档，数据全程不出本机。</p>
        <div class="about-rows">
          <div class="about-row">
            <span class="ar-label">当前版本</span>
            <b class="ar-value">v{{ meta ? meta.version : '…' }}</b>
          </div>
          <div class="about-row">
            <span class="ar-label">检查更新</span>
            <span class="ar-value check-group">
              <button class="footer-btn" :disabled="checkState === 'checking' || updateBusy" @click="onCheckUpdate">
                {{ checkState === 'checking' ? '检测中…' : '检查更新' }}
              </button>
              <span v-if="checkState === 'newer'" class="cr cr-new">发现新版本 v{{ foundVersion }}</span>
              <span v-else-if="checkState === 'current'" class="cr cr-ok">已是最新</span>
              <span v-else-if="checkState === 'unavailable'" class="cr cr-fail">检测失败（离线或网络受限）</span>
            </span>
          </div>
          <!-- 更新进度：下载状态与失败原因都必须看得见（早先只进 console，打包态等于藏起来） -->
          <div v-if="updateRowVisible" class="about-row">
            <span class="ar-label">更新进度</span>
            <span class="ar-value check-group">
              <span v-if="updatePhase === 'error'" class="cr cr-fail">更新失败：{{ updateState.message || '未知原因' }}</span>
              <span v-else-if="updateMsg" class="cr cr-warn">{{ updateMsg }}</span>
              <span v-else-if="updatePhaseText" class="cr" :class="updatePhase === 'downloaded' ? 'cr-ok' : 'cr-new'">{{ updatePhaseText }}</span>
              <button v-if="updatePhase === 'downloaded'" class="footer-btn" @click="onInstallUpdate">立即重启安装</button>
            </span>
          </div>
          <div class="about-row">
            <span class="ar-label" title="系统缓存与出片派生件都可安全清理（会自动重建）；「残留」是已删除工程留下的版本文件，删了不可恢复">缓存与残留</span>
            <span class="ar-value check-group">
              <button class="footer-btn" :disabled="clearingCache" @click="onClearCache">
                {{ clearingCache ? '清理中…' : '清理缓存与残留（' + fmtCacheSize(reclaimableSize) + '）' }}
              </button>
              <span v-if="!clearingCache && !cacheOk" class="cr cr-fail">缓存大小读取失败</span>
              <span v-else-if="!clearingCache && cacheMsg" class="cr" :class="cacheMsgFail ? 'cr-fail' : 'cr-warn'">{{ cacheMsg }}</span>
              <span v-else-if="!clearingCache && reclaimableSize === 0" class="cr cr-ok">缓存已空</span>
            </span>
          </div>
          <div class="about-row">
            <span class="ar-label">下载 / 更新</span>
            <a v-if="meta && meta.releasesUrl" class="ar-link" :href="meta.releasesUrl" target="_blank">前往发布页</a>
          </div>
          <div class="about-row">
            <span class="ar-label">问题反馈</span>
            <a v-if="meta && meta.feedbackUrl" class="ar-link" :href="meta.feedbackUrl" target="_blank">提交反馈</a>
          </div>
          <div class="about-row">
            <span class="ar-label">开源协议</span>
            <span class="ar-value">MIT</span>
          </div>
        </div>
        <div class="onboard-actions">
          <span class="onboard-note">启动时检查已发布版本并后台下载更新，确认后重启安装，不上传名单或模板</span>
          <button class="footer-btn" @click="showAbout = false">关闭</button>
        </div>
      </div>
    </div>

    <!-- 应用内使用说明 -->
    <GuideDialog v-if="showGuide" @close="showGuide = false" />

    <!-- 数据目录迁移后的重启确认 -->
    <div v-if="showRestart" class="onboard-mask">
      <div class="onboard">
        <h3 class="onboard-title">{{ pendingReset ? '将恢复默认数据目录' : '已安排迁移数据目录' }}</h3>
        <p class="onboard-desc">
          {{
            pendingReset
              ? '重启后数据将从默认位置读取（自定义目录中的现有数据保留不动）。'
              : '下次启动时会复制最新数据到新目录并启用。重启前仍可继续使用，原目录会保留作为备份。'
          }}
        </p>
        <div class="onboard-actions">
          <button class="onboard-skip" @click="showRestart = false">稍后手动重启</button>
          <button class="onboard-next" @click="onRelaunch">立即重启</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.app-shell {
  display: flex;
  flex-direction: column;
  height: 100vh;
}

.app-header {
  display: flex;
  align-items: center;
  gap: clamp(12px, 1.3vw, 28px);
  padding: 12px 24px;
  border-bottom: 1px solid var(--line);
  background: var(--paper-card);
}

.tb-spacer { flex: 1; }

.theme-toggle {
  padding: 5px 14px;
  border: 1px solid var(--line-strong);
  border-radius: 6px;
  background: var(--paper-card);
  color: var(--ink-2);
  font-size: 12px;
}

.theme-toggle:hover {
  border-color: var(--cinnabar);
  color: var(--accent-ink);
}

/* 新版本横幅 */
.update-bar {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 7px 24px;
  background: var(--cinnabar-soft);
  border-bottom: 1px solid var(--cinnabar);
  font-size: 13px;
}

.ub-text {
  color: var(--ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ub-link {
  flex-shrink: 0;
  color: var(--accent-ink);
  text-decoration: underline;
}

.ub-state { flex-shrink: 0; color: var(--ink-2); }

/* 横幅里的动作按钮：与「前往发布页」区分开——那是真下载，这是外部链接 */
.ub-action {
  flex-shrink: 0;
  padding: 2px 12px;
  border: 1px solid var(--cinnabar);
  border-radius: 5px;
  background: var(--paper-card);
  color: var(--accent-ink);
  font-size: 12px;
}

.ub-action:disabled { opacity: 0.6; }

.ub-close {
  flex-shrink: 0;
  margin-left: auto;
  padding: 2px 12px;
  border: 1px solid var(--line-strong);
  border-radius: 5px;
  background: var(--paper-card);
  color: var(--ink-2);
  font-size: 12px;
}

.ub-close:hover { color: var(--cinnabar); border-color: var(--cinnabar); }

/* 关于弹窗 */
.about { width: 460px; }

.about-rows {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 6px 0 20px;
  padding: 14px 16px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--paper);
}

.about-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

/* 标签列不许被压缩：结果文案可能很长（如「…被系统占用，将在下次启动时清理；清理了 3 个出片派生件（2.0 MB）」），
   一旦允许收缩，中文标签会退化成逐字换行的竖排（「缓存 / 与残 / 留」）——实测截图可见。 */
.ar-label { flex: 0 0 auto; white-space: nowrap; font-size: 13px; color: var(--stone); }

.ar-value { font-size: 13px; color: var(--ink); }

.ar-link { font-size: 13px; color: var(--cinnabar); text-decoration: underline; }

.check-group { display: flex; align-items: center; gap: 10px; }

.cr { font-size: 12px; }
.cr-ok { color: var(--ink-2); }
.cr-new { color: var(--cinnabar); font-weight: 600; }
.cr-fail { color: var(--stone); }
/* 「当场清不掉、排到下次启动」这类需要用户知情的中间态 */
.cr-warn { color: var(--warn); }

.onboard-actions .onboard-note { margin: 0; }

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
  white-space: nowrap;
}
.brand-logo-svg { flex: none; display: block; }

.brand-seal {
  font-size: 20px;
  font-weight: 700;
  color: var(--accent-ink);
  letter-spacing: 2px;
}

.brand-sub {
  font-size: 12px;
  color: var(--ink-2);
}

.app-nav {
  display: flex;
  gap: 8px;
}

.nav-item {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 6px 12px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--ink-2);
  flex: none;
  white-space: nowrap;
}

.nav-item:hover {
  border-color: var(--line);
  background: var(--paper);
}

.nav-item.active {
  border-color: var(--cinnabar);
  background: var(--cinnabar-soft);
}

.nav-label {
  font-size: 14px;
  font-weight: 600;
  color: var(--ink);
}

.nav-item.active .nav-label {
  color: var(--accent-ink);
}

.nav-hint {
  font-size: 11px;
  color: var(--stone);
}

@media (max-width: 1280px) {
  .app-header { gap: 10px; padding: 10px 18px; }
  .brand-sub, .nav-hint { display: none; }
  .app-nav { min-width: 0; gap: 4px; overflow-x: auto; }
  .nav-item { padding: 7px 8px; }
  .theme-toggle { flex: none; padding: 5px 8px; white-space: nowrap; }
}
@media (max-width: 1050px) {
  .app-header { gap: 6px; padding-inline: 10px; }
  .brand { gap: 6px; }
  .brand-seal { font-size: 18px; letter-spacing: 1px; }
  .app-nav { gap: 2px; }
  .nav-item { padding-inline: 5px; }
}

.app-main {
  flex: 1;
  overflow: auto;
  /* 页面头行已并入顶栏，顶部 24px 会读成一条空带；收掉顶部内边距，内容从最顶开始。 */
  padding: 0 24px 24px;
}

/* ── 顶栏页面动作与配色 ─────────────────────────────────────────── */
.header-action { display: inline-flex; align-items: center; gap: 6px; flex: none; white-space: nowrap; }
.header-error.notice { top: 12px; bottom: auto; }

.accent-picker { position: relative; flex: none; }
.accent-trigger { display: inline-flex; align-items: center; gap: 6px; }
.accent-dot {
  display: inline-block; width: 10px; height: 10px; border-radius: 50%;
  box-shadow: 0 0 0 1px var(--line-strong); flex: none;
}
.accent-menu {
  position: absolute; top: calc(100% + 6px); right: 0; z-index: 60;
  display: grid; gap: 2px; min-width: 168px; padding: 6px;
  background: var(--paper-card); border: 1px solid var(--line-strong);
  border-radius: 10px; box-shadow: 0 8px 24px rgba(43, 38, 34, 0.18);
}
.accent-option {
  display: flex; align-items: center; gap: 8px; width: 100%;
  padding: 7px 9px; border: 0; background: transparent; text-align: left; font-size: 13px;
}
.accent-option:hover { background: var(--cinnabar-soft); }
.accent-option.active { font-weight: 600; color: var(--cinnabar); }
.accent-custom {
  display: flex; align-items: center; gap: 8px; margin-top: 4px; padding: 7px 9px;
  border-top: 1px solid var(--line); font-size: 13px;
}
.accent-custom input[type='color'] { width: 28px; height: 22px; padding: 0; border: 1px solid var(--line-strong); border-radius: 4px; background: none; cursor: pointer; }
.accent-custom code { font: 11px ui-monospace, Consolas, monospace; color: var(--ink-2); }

.app-footer {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 24px;
  border-top: 1px solid var(--line);
  background: var(--paper-card);
}

.footer-meta {
  font-size: 11px;
  color: var(--stone);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.footer-badge {
  display: inline-block;
  margin-left: 6px;
  padding: 1px 7px;
  border: 1px solid var(--cinnabar);
  border-radius: 8px;
  color: var(--accent-ink);
  font-size: 10px;
}

.footer-btn {
  flex-shrink: 0;
  padding: 2px 10px;
  border: 1px solid var(--line-strong);
  border-radius: 5px;
  background: var(--paper-card);
  color: var(--ink-2);
  font-size: 11px;
}

.footer-btn:hover {
  border-color: var(--cinnabar);
  color: var(--accent-ink);
}

.footer-error {
  color: var(--danger);
}

.onboard-mask {
  position: fixed;
  inset: 0;
  background: rgba(30, 26, 20, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 200;
}

.onboard {
  width: 440px;
  background: var(--paper-card);
  border: 1px solid var(--line-strong);
  border-radius: 12px;
  padding: 28px 30px 22px;
  box-shadow: var(--shadow);
}

.onboard-dots {
  display: flex;
  gap: 8px;
  margin-bottom: 18px;
}

.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--line-strong);
}

.dot.active {
  background: var(--cinnabar);
}

.onboard-title {
  margin: 0 0 10px;
  font-size: 17px;
  color: var(--ink);
}

.onboard-desc {
  margin: 0 0 8px;
  font-size: 14px;
  line-height: 1.8;
  color: var(--ink-2);
}

.onboard-note {
  margin: 0 0 20px;
  font-size: 12px;
  color: var(--stone);
}

.onboard-actions {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.onboard-skip {
  border: none;
  background: transparent;
  color: var(--stone);
  font-size: 13px;
}

.onboard-skip:hover { color: var(--ink-2); }

.onboard-next {
  padding: 8px 26px;
  border: 1px solid var(--accent-solid);
  border-radius: 6px;
  background: var(--accent-solid);
  /* 实底强调色上的前景取 accent.js 算出的黑/白，不写死白字：
     选鲜黄这类高亮强调色时白字对比只剩 1.07:1。 */
  color: var(--on-accent);
  font-size: 13px;
}

.onboard-next:hover { opacity: 0.92; }
</style>
