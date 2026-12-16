<script setup>
import { computed, ref, watch } from 'vue'

const props = defineProps({
  profileKey: { type: String, required: true },
  offset: Object,
  disabled: Boolean,
  canTrial: Boolean,
  page: Number,
})
const emit = defineEmits(['apply', 'trial', 'compare', 'invalid'])
const storageKey = 'printpress-printer-offset-v1:' + props.profileKey
const name = ref('')
const x = ref(props.offset?.x ?? 0)
const y = ref(props.offset?.y ?? 0)
const devices = ref([])
const profiles = ref([])
const note = ref('')
const valid = value => Number.isFinite(value) && Math.abs(value) <= 20
const validOffset = computed(() => valid(x.value) && valid(y.value))
const step = ref(0.5)
const comparing = ref(false)
const measuring = ref(false)
const measuredX = ref(0), measuredY = ref(0)
const xDirection = ref(1), yDirection = ref(1)
const initial = ref({ x: 0, y: 0 })
const px = computed(() => Math.min(22, 62 / Math.max(1, Math.abs(props.offset?.y || 0)), 106 / Math.max(1, Math.abs(props.offset?.x || 0))))
const description = computed(() => {
  const { x = 0, y = 0 } = props.offset || {}
  return [x && (x > 0 ? '右移 ' : '左移 ') + Math.abs(x) + ' mm', y && (y > 0 ? '下移 ' : '上移 ') + Math.abs(y) + ' mm'].filter(Boolean).join(' · ') || '原位，未偏移'
})
const clamp = v => Math.max(-20, Math.min(20, Math.round(v * 10) / 10))
const correction = computed(() => {
  if (![measuredX.value, measuredY.value].every(n => Number.isFinite(n) && n >= 0)) return null
  // 以本次试打已用的补偿为基准，第二次测量只需补足剩下的误差。
  const nextX = (props.offset?.x || 0) - measuredX.value * xDirection.value
  const nextY = (props.offset?.y || 0) - measuredY.value * yDirection.value
  return valid(nextX) && valid(nextY) ? { x: clamp(nextX), y: clamp(nextY) } : null
})
function correct() {
  if (!correction.value || props.disabled) return
  x.value = correction.value.x
  y.value = correction.value.y
  measuredX.value = measuredY.value = 0
  measuring.value = false
  apply()
}
function move(dx, dy) {
  if (props.disabled) return
  x.value = clamp((props.offset?.x || 0) + dx * step.value)
  y.value = clamp((props.offset?.y || 0) + dy * step.value)
  apply()
}
function compare(state) {
  comparing.value = state
  emit('compare', state)
}
let drag
function startDrag(e) {
  if (props.disabled || e.button !== 0) return
  e.currentTarget.setPointerCapture(e.pointerId)
  drag = { id: e.pointerId, x: e.clientX, y: e.clientY, scale: px.value, from: props.offset }
}
function dragTo(e) {
  if (!drag || drag.id !== e.pointerId || props.disabled) return
  x.value = clamp((drag.from?.x || 0) + (e.clientX - drag.x) / drag.scale)
  y.value = clamp((drag.from?.y || 0) + (e.clientY - drag.y) / drag.scale)
  apply()
}
function revert() {
  clearMeasurement()
  name.value = ''
  x.value = initial.value.x
  y.value = initial.value.y
  apply()
}
const pendingMeasurement = computed(() => measuring.value && (!correction.value || !!measuredX.value || !!measuredY.value))
watch(() => !validOffset.value || pendingMeasurement.value, invalid => emit('invalid', invalid))
function clearMeasurement() {
  measuring.value = false
  measuredX.value = measuredY.value = 0
}
function beginMeasurement() {
  x.value = props.offset?.x ?? 0
  y.value = props.offset?.y ?? 0
  measuring.value = true
}
const changed = computed(() => x.value !== (props.offset?.x ?? 0) || y.value !== (props.offset?.y ?? 0))
const choices = computed(() => [...new Set([...profiles.value.map(item => item.name), ...devices.value])])
const saved = computed(() => profiles.value.find(item => item.name === name.value.trim()))
watch(() => props.offset, offset => {
  if (!changed.value) return
  name.value = ''
  x.value = offset?.x ?? 0
  y.value = offset?.y ?? 0
  note.value = ''
})

async function onToggle(event) {
  compare(false)
  if (!event.target.open) {
    clearMeasurement()
    x.value = props.offset?.x ?? 0
    y.value = props.offset?.y ?? 0
    return
  }
  initial.value = props.offset || { x: 0, y: 0 }
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) || '[]')
    profiles.value = stored.filter(item => typeof item?.name === 'string' && valid(item.x) && valid(item.y))
  } catch { note.value = '无法读取本机校准方案，可手动输入偏移。' }
  try { devices.value = await window.printpress.listPrinters() }
  catch { note.value = '打印机列表暂不可用，可手动输入方案名。' }
}
function selectProfile(value) {
  clearMeasurement()
  name.value = value
  x.value = saved.value?.x ?? 0
  y.value = saved.value?.y ?? 0
  apply()
}
function apply() {
  if (props.disabled || !validOffset.value) return
  compare(false)
  note.value = ''
  emit('apply', x.value || y.value ? { x: x.value, y: y.value } : null)
}
function store(remove) {
  if (!name.value.trim() || (!remove && !validOffset.value)) return
  const next = profiles.value.filter(item => item !== saved.value)
  if (!remove) next.unshift({ name: name.value.trim(), x: x.value, y: y.value })
  try {
    localStorage.setItem(storageKey, JSON.stringify(next))
    profiles.value = next
    if (remove) selectProfile('')
    else apply()
    note.value = remove ? '方案已删除，偏移已归零。' : '已按当前模板和纸张保存到本机。'
  } catch { note.value = '本机保存失败，请检查可用空间。' }
}
</script>

<template>
  <details class="calibration" data-testid="print-calibration" @toggle="onToggle">
    <summary>打印校准 <span v-if="offset">· X {{ offset.x }} / Y {{ offset.y }} mm</span></summary>
    <fieldset :disabled="disabled">
      <div class="workbench">
        <div class="diagram" data-testid="calibration-drag" :style="{ '--unit': px + 'px' }"
          @pointerdown="startDrag" @pointermove="dragTo" @lostpointercapture="drag = null">
          <div class="origin">原位</div>
          <div v-if="!comparing" class="target" data-testid="calibration-target" :style="{ marginLeft: (offset?.x || 0) * px + 'px', marginTop: (offset?.y || 0) * px + 'px' }">印迹</div>
          <span>拖动微调 · 每格 1 mm</span>
        </div>
        <div class="tuning">
          <div class="controls">
            <strong aria-live="polite">{{ comparing ? '正在对照原位' : description }}</strong>
            <button data-testid="calibration-compare" :disabled="!offset" @pointerdown="$event.currentTarget.setPointerCapture($event.pointerId); compare(true)" @lostpointercapture="compare(false)" @keydown.space.prevent="compare(true)" @keyup.space="compare(false)" @blur="compare(false)">按住看原位</button>
            <button data-testid="calibration-reset" @click="selectProfile('')">归零</button>
            <button @click="revert">撤回本次调整</button>
          </div>
          <div class="controls">
            <div class="mode" role="group" aria-label="校准方式">
              <button :aria-pressed="!measuring" @click="clearMeasurement">手动移动</button>
              <button data-testid="calibration-measure" :aria-pressed="measuring" @click="beginMeasurement">按实测偏差修正</button>
            </div>
            <template v-if="measuring">
              <label><select class="step" v-model.number="xDirection" aria-label="纸上横向偏差"><option :value="1">偏右</option><option :value="-1">偏左</option></select>
                <input type="number" step="0.1" min="0" v-model.number="measuredX" data-testid="measured-x" aria-label="纸上水平偏差"> mm</label>
              <label><select class="step" v-model.number="yDirection" aria-label="纸上纵向偏差" data-testid="measured-y-direction"><option :value="1">偏下</option><option :value="-1">偏上</option></select>
                <input type="number" step="0.1" min="0" v-model.number="measuredY" data-testid="measured-y" aria-label="纸上垂直偏差"> mm</label>
              <button data-testid="apply-correction" :disabled="!correction || (!measuredX && !measuredY)" @click="correct">反向修正</button>
            </template>
            <template v-else>
            <label>步长<select v-model.number="step" class="step" data-testid="calibration-step"><option v-for="n in [0.1,0.5,1,2,5]" :key="n" :value="n">{{ n }} mm</option></select></label>
            <button v-for="([title,dx,dy], i) in [['← 左',-1,0],['右 →',1,0],['↑ 上',0,-1],['↓ 下',0,1]]"
              :key="i" :data-testid="'calibration-move-' + i" @click="move(dx,dy)">{{ title }}</button>
            <label>水平 X<input v-model.number="x" @input="apply" data-testid="calibration-x" type="number" min="-20" max="20" step="0.1"> mm</label>
            <label>垂直 Y<input v-model.number="y" @input="apply" data-testid="calibration-y" type="number" min="-20" max="20" step="0.1"> mm</label>
            </template>
          </div>
          <p v-if="measuring && !correction" role="alert">偏差请填正数或零，修正后每个方向不能超过 20 mm。</p>
          <p v-else-if="measuring">填入这次试打偏离目标的距离，没偏填 0。修正后 X {{ correction.x }} mm，Y {{ correction.y }} mm。</p>
          <p v-else>蓝色为印迹，虚线为原位。拖动或输入即生效，右、下为正。已经试打过可选「按实测偏差修正」。</p>
        <div class="controls">
        <label>打印机方案
          <select data-testid="calibration-profile" :value="choices.includes(name) ? name : ''" @change="selectProfile($event.target.value)">
            <option value="">{{ offset && !choices.includes(name) ? '临时偏移' : '无偏移' }}</option>
            <option v-for="item in choices" :key="item" :value="item">{{ item }}{{ profiles.some(p => p.name === item) ? '（已保存）' : '' }}</option>
          </select>
        </label>
        <input v-model="name" data-testid="calibration-name" type="text" placeholder="或输入方案名" maxlength="160" aria-label="校准方案名称">
        <button :disabled="!name.trim() || !validOffset || pendingMeasurement" data-testid="calibration-save" @click="store(false)">{{ saved ? '更新方案' : '保存方案' }}</button>
        <button v-if="saved" @click="store(true)">删除方案</button>
        <button class="trial" data-testid="calibration-trial" :disabled="!canTrial || comparing || changed || !validOffset || pendingMeasurement" @click="emit('trial')">试打第 {{ page }} 页</button>
        </div>
      <p>仅直接打印与试打使用偏移，纸外内容会裁掉。请在系统对话框选对应设备，按实际大小打印。</p>
      <p v-if="!validOffset" role="alert">水平和垂直偏移均须在 −20 到 20 mm 之间。</p>
      <p v-else-if="note" role="status">{{ note }}</p>
        </div>
      </div>
    </fieldset>
  </details>
</template>

<style scoped>
.calibration { font-size: 12px; color: var(--ink-2); min-width: 0; }
.calibration[open] { flex: 1 0 100%; border-top: 1px solid var(--line); padding-top: 8px; }
summary { cursor: pointer; font-weight: 600; color: var(--accent-ink); padding: 7px 10px; border: 1px solid var(--line); border-radius: 6px; width: fit-content; }
fieldset { border: 0; padding: 10px 0 0; margin: 0; min-width: 0; }
.controls, label { display: flex; align-items: center; gap: 6px; }
.controls { flex-wrap: wrap; gap: 8px; }
.workbench { display: flex; gap: 16px; flex-wrap: wrap; align-items: center; }
.tuning { display: grid; gap: 8px; flex: 1 1 540px; }
.diagram { position: relative; width: 278px; height: 184px; max-width: 100%; overflow: hidden; touch-action: none; cursor: move; user-select: none; background: linear-gradient(#dce5ee 1px,transparent 1px),linear-gradient(90deg,#dce5ee 1px,transparent 1px),#f7fafc; background-size: var(--unit) var(--unit); background-position: center; border: 1px solid #c1cfdd; border-radius: 8px; }
.origin, .target { position: absolute; left: 50%; top: 50%; transform: translate(-50%,-50%); padding: 4px 8px; font-size: 16px; font-weight: bold; border: 1.5px dashed #85542a; color: #85542a; border-radius: 4px; }
.target { border: 1.5px solid #2365eb; background: #2164eae8; color: white; }
.diagram span { position:absolute; bottom:0; left:0; right:0; text-align:center; background:#edf4fd; color:#405577; padding:3px; font-size:11px; }
.controls strong { color: var(--accent-ink); font-size: 14px; min-width: 150px; }
.step { width: 86px; }
.mode { display: flex; gap: 0; }
.mode button:first-child { border-radius: 5px 0 0 5px; }
.mode button:last-child { border-radius: 0 5px 5px 0; }
.mode button[aria-pressed=true] { color: var(--accent-ink); background: var(--cinnabar-soft); border-color: var(--cinnabar); }
input, select, button { font: inherit; color: var(--ink); border: 1px solid var(--line-strong); border-radius: 5px; background: var(--paper-card); padding: 6px; }
input[type=number] { width: 72px; }
select, input[type=text] { width: 160px; }
button { cursor: pointer; }
button:hover:enabled, .trial { color: var(--accent-ink); border-color: var(--cinnabar); }
button:disabled { opacity: .52; cursor: default; }
.trial:enabled { background: var(--cinnabar); color: white; }
p { margin: 0; line-height: 1.5; }
p[role] { color: var(--accent-ink); }
</style>
