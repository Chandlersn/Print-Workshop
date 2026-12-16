import assert from 'node:assert/strict'
import { ref } from 'vue'
import { fingerprint, useDesignFingerprint } from '../src/lib/design-fingerprint.js'

// 草稿跨版本保留，已保存的基准沿用旧版本按键排序的 JSON。
function legacy({ id, revision, createdAt, updatedAt, ...content }) {
  return JSON.stringify(content, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item)
}
const doc = ref({
  id:'d', revision:1, name:'多层工程', artboard:{ h:210, w:297 },
  layers:[
    { id:'a', x:0, fillPaint:{ stops:[{ offset:0, color:'#ffffff' }, { offset:1, color:'#000000' }] } },
    { id:'b', x:10, crop:{ width:1, x:0 } },
  ],
  assets:{ logo:{ path:'one', size:1 } },
})
const current = useDesignFingerprint(doc)
function check() {
  const expected = legacy(doc.value)
  assert.equal(current.value, expected)
  assert.equal(fingerprint(doc.value), expected)
  return expected
}
const original = check()
doc.value.revision++
doc.value.updatedAt = 'new'
doc.value.assets.logo = { size:1, path:'one' }
assert.equal(check(), original)
for (const edit of [
  d => d.artboard.w++,
  d => d.layers[0].fillPaint.stops[0].color = '#111111',
  d => d.layers[1].crop.x++,
  d => d.layers[0].visible = false,
  d => delete d.layers[1].crop,
  d => d.layers.reverse(),
  d => d.layers.splice(1, 1),
  d => d.assets.logo.path = 'two',
  d => d.guides = [{ position:20, axis:'y' }],
]) {
  edit(doc.value)
  assert.notEqual(check(), original)
  doc.value = JSON.parse(original)
  assert.equal(check(), original)
}

// 读取计数独立于机器速度，防止改尺寸或移动别的图层又遍历回全部属性。
let reads = 0
doc.value.layers.push({ id:'unchanged', get x() { reads++; return 20 } })
const before = current.value
const initialReads = reads
assert.ok(initialReads > 0)
for (let i = 1; i <= 100; i++) {
  doc.value.artboard.w++
  doc.value.layers[0].x = i
  assert.notEqual(current.value, before)
}
assert.equal(reads, initialReads)
console.log('PASS 底图草稿兼容、嵌套修改、换序和连续编辑的图层复用')
