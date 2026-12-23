<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { toUserMessage } from '../../electron/user-error.cjs'
import AppIcon from './AppIcon.vue'
import { photoBackgrounds } from '../lib/photo-processing.js'

const props = defineProps({ request: Object, models: Array, selected: String, sampleName: String, edited: Boolean })
const emit = defineEmits(['choose', 'close'])
const dialog = ref(null), background = ref(photoBackgrounds[0]), zoom = ref(1)
const cards = ref(props.models.map(model => ({
  ...model, state: !model.ready ? 'missing' : model.deferComparison ? 'deferred' : 'waiting'
})))
const running = computed(() => cards.value.find(card => card.state === 'running'))
const completed = computed(() => cards.value.filter(card => card.state === 'done').length)
const available = cards.value.filter(card => card.ready)
const offset = ref({ x: 0, y: 0 })
const transform = computed(() => `translate(${offset.value.x}%, ${offset.value.y}%) scale(${zoom.value})`)
let active = true, drag = null
function changeZoom(value) {
  zoom.value = value
  offset.value = { x: 0, y: 0 }
}
function startDrag(event) {
  if (zoom.value === 1 || event.button !== 0) return
  const { width, height } = event.currentTarget.getBoundingClientRect()
  drag = { id: event.pointerId, x: event.clientX, y: event.clientY, width, height, origin: offset.value }
  event.currentTarget.setPointerCapture(event.pointerId)
}
function move(event) {
  if (!drag || drag.id !== event.pointerId) return
  const bound = (zoom.value - 1) * 50
  const limit = value => Math.min(bound, Math.max(-bound, value))
  offset.value = {
    x: limit(drag.origin.x + 100 * (event.clientX - drag.x) / drag.width),
    y: limit(drag.origin.y + 100 * (event.clientY - drag.y) / drag.height)
  }
}
async function compare(queue) {
  // Share one immutable photo/recipe snapshot. Submit one request at a time so
  // closing the dialog also cancels every model that has not yet started.
  for (const card of queue) {
    if (!active) return
    card.state = 'running'
    try {
      const result = await window.printpress.previewPhotoProcessing({ ...props.request, model: card.id, compare: true })
      if (!active) return
      card.src = `pp://media/${result.asset.id}`
      card.metrics = result.metrics
      card.state = 'done'
    } catch (err) {
      if (!active) return
      card.error = toUserMessage(err)
      card.state = 'error'
    }
  }
}
onMounted(() => { dialog.value.showModal(); compare(available.filter(card => card.state === 'waiting')) })
onBeforeUnmount(() => { active = false; dialog.value.close() })
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" aria-labelledby="model-comparison-title" data-testid="photo-model-dialog" @cancel.prevent="emit('close')">
      <header>
        <div class="title">
          <h2 id="model-comparison-title">抠图模型对比</h2>
          <p :title="sampleName">{{ sampleName }} · 输出 {{ request.recipe.width }} × {{ request.recipe.height }} px</p>
        </div>
        <button class="close" aria-label="关闭对比" data-testid="photo-model-close" @click="emit('close')"><AppIcon name="close" /></button>
      </header>
      <div class="toolbar">
        <div role="group" aria-label="预览底色">
          <button v-for="bg in photoBackgrounds" :key="bg.id" :aria-pressed="background.id === bg.id" @click="background = bg"><i :class="bg.id" :style="{ backgroundColor: bg.color }" />{{ bg.name }}</button>
        </div>
        <div role="group" aria-label="同步缩放">
          <button v-for="z in [1, 2, 4]" :key="z" :aria-pressed="zoom === z" @click="changeZoom(z)">{{ z === 1 ? '适应' : z + '×' }}</button>
        </div>
        <span v-if="zoom > 1">拖动任一照片，同步查看细节</span>
        <span v-else>放大后可同步拖动</span>
      </div>
      <div class="results" :style="{ '--photo-ratio': request.recipe.width / request.recipe.height }">
        <article v-for="card in cards" :key="card.id" :data-model="card.id" :data-state="card.state" :class="{ current: selected === card.id }">
          <h3>{{ card.name }} <small>{{ selected === card.id ? '当前' : card.label }}</small></h3>
          <div v-if="card.src" class="frame" :class="[background.id, { movable: zoom > 1 }]" :style="{ backgroundColor: background.color }"
            @pointerdown="startDrag" @pointermove="move" @lostpointercapture="drag = null">
            <img :src="card.src" :alt="card.name + ' 抠图效果'" draggable="false" :style="{ transform }">
          </div>
          <div v-else-if="card.state === 'deferred'" class="frame pending">
            可用内存较少，精细模型可能占用 6 GiB 以上内存。
            <button data-testid="photo-model-run-deferred" :disabled="!!running" @click="compare([card])">单独测试精细模型</button>
          </div>
          <div v-else class="frame pending" :class="{ failure: card.error }">
            <span v-if="card.state === 'running'" class="spinner" aria-hidden="true" />
            {{ card.error || (card.state === 'missing' ? '未安装此模型' : card.state === 'running' ? '正在抠图…' : '等待处理') }}
          </div>
          <dl v-if="card.metrics">
            <div><dt>推理耗时</dt><dd>{{ (card.metrics.inferenceMs / 1000).toFixed(2) }} 秒</dd></div>
            <div><dt>进程内存</dt><dd>{{ Math.round(card.metrics.peakRss / 1048576) }} MiB</dd></div>
            <div><dt>模型输入</dt><dd>{{ card.metrics.width }} × {{ card.metrics.height }}</dd></div>
          </dl>
          <button :class="selected === card.id ? 'btn-primary' : 'btn-ghost'" :disabled="card.state !== 'done'" :aria-label="'选用 ' + card.name" @click="emit('choose', card.id)">选用此模型</button>
        </article>
      </div>
      <footer>
        <p v-if="selected === 'smart'">当前使用智能模式。选用任一模型会切换为固定模型，关闭窗口可保留智能模式。</p>
        <p role="status">{{ running ? `正在测试 ${running.name}（${available.indexOf(running) + 1}/${available.length}）` : `已生成 ${completed} / ${available.length} 张预览` }} · 选用后返回预览，点击应用才会保存。{{ edited ? '重新抠图会替换此人的手工修补。' : '' }}</p>
        <p>每款模型在本机重新推理一次。耗时不含模型加载和图片编解码。内存为推理期间采样的主进程峰值，含应用开销。底色只用于查看。</p>
      </footer>
    </dialog>
  </Teleport>
</template>

<style scoped>
dialog { width:min(1280px,calc(100vw - 48px)); max-width:none; max-height:calc(100vh - 44px); padding:22px 24px; color:var(--ink); background:var(--paper-card); border:1px solid var(--line); border-radius:14px; box-shadow:0 20px 64px #0003; }
dialog::backdrop { background:#0d152586; }
header, .toolbar, .toolbar div, .toolbar button, h3, dl div, .close { display:flex; align-items:center; }
header, h3, dl div { justify-content:space-between; gap:10px; }
.title { min-width:0; }
h2, h3, p, dl, dd { margin:0; }
h2 { font-size:18px; }
h3 { font-size:14px; min-height:23px; }
h3 small { font-size:12px; font-weight:400; color:var(--stone); }
.current h3 small { color:var(--accent-ink); font-weight:600; }
p, .toolbar span, dl { color:var(--stone); font-size:12px; line-height:1.7; }
header p { margin-top:3px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.close { padding:7px; border:none; }
.toolbar { flex-wrap:wrap; margin:16px 0; gap:10px 20px; }
.toolbar div { gap:5px; }
.toolbar button { font-size:12px; padding:6px 10px; gap:6px; }
.toolbar button[aria-pressed="true"] { color:var(--accent-ink); border-color:var(--accent-ink); background:var(--cinnabar-soft); }
i { width:13px; height:13px; border-radius:3px; border:1px solid #858c9980; }
.grid { background:repeating-conic-gradient(#dce0e5 0% 25%, #fff 0% 50%) 0 0 / 16px 16px; }
i.grid { background-size:8px 8px; }
.results { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:12px; }
article { display:flex; flex-direction:column; gap:10px; padding:12px; border:1px solid var(--line); border-radius:10px; min-width:0; }
article.current { border-color:var(--accent-ink); }
article > button { margin-top:auto; }
.frame { width:100%; aspect-ratio:var(--photo-ratio); min-height:145px; max-height:min(42vh,410px); border-radius:6px; overflow:hidden; outline:1px solid #80808035; outline-offset:-1px; }
.pending { display:flex; flex-direction:column; align-items:center; justify-content:center; padding:12px; gap:10px; text-align:center; font-size:12px; color:var(--stone); background:var(--paper); overflow-wrap:anywhere; }
.failure { color:var(--danger); }
.movable { cursor:grab; touch-action:none; }
.movable:active { cursor:grabbing; }
img { display:block; width:100%; height:100%; object-fit:contain; pointer-events:none; }
dl { font-variant-numeric:tabular-nums; }
dd, footer p:first-child { color:var(--ink-2); }
footer { margin-top:16px; }
.spinner { width:19px; height:19px; border:2px solid var(--line-strong); border-top-color:var(--accent-ink); border-radius:50%; animation:rotate .9s linear infinite; }
@keyframes rotate { to { transform:rotate(360deg); } }
@media(max-width:960px) { .results { grid-template-columns:repeat(2,minmax(0,1fr)); } .frame { height:32vh; } }
@media(max-width:560px) { .results { grid-template-columns:minmax(0,1fr); } dialog { width:calc(100vw - 18px); padding:14px; } }
</style>
