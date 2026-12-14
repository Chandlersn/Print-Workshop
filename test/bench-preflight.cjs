'use strict'
// Synthetic data only. Deterministic width probe to isolate layout work from font rendering.
const assert = require('node:assert/strict')
const { performance } = require('node:perf_hooks')
const { reviewBatch, createReview } = require('../src/lib/batch-review.cjs')
const columns = ['编号', '姓名', '场次', '类别', '部门', '地址'].map(key => ({ key, printOn:true }))
const rows = Array.from({ length:5000 }, (_, i) => ({
  编号:String(i + 1).padStart(6,'0'), 姓名:'参会人' + i, 场次:'第' + (i % 6) + '场',
  类别:i % 3 ? '参会代表' : '特邀嘉宾', 部门:'第' + (i % 50) + '组', 地址:'第一会议中心三层报告厅',
}))
const ds = { columns, rows }
const tpl = { fields:columns.map(({ key }, i) => ({
  column:key, x:10, y:4 + 15*i, fontSize:15, fitMode:'shrink', boxWidth:60, minFontSize:9,
})) }
const indexes = rows.map((_, i) => i)
const photo = { itemSize:{ w:100, h:150 }, issues:[], warnings:[], blankPhotoRows:[] }
let probes = 0
function measure(text, size) { probes++; return [...text].length * size * .8 }
const results = []
for (let run = 0; run < 4; run++) {
  probes = 0
  const start = performance.now()
  const scan = createReview?.(ds, tpl, indexes, photo, measure)
  if (scan) scan.advance(indexes.length)
  const review = key => scan ? scan.result(key) : reviewBatch(ds, tpl, indexes, photo, key, measure)
  const all = review('')
  const middle = performance.now(), firstProbes = probes
  const unique = review('编号')
  const repeated = review('部门')
  const end = performance.now()
  assert.equal(all.clean.length, rows.length)
  assert.deepEqual(unique, all)
  assert.equal(repeated.clean.length, 0)
  assert.equal(repeated.problems.length, rows.length)
  if (run) results.push({ firstMs:Math.round(middle-start), switchTwiceMs:Math.round(end-middle), firstProbes, extraProbes:probes-firstProbes })
}
console.log(JSON.stringify({ node:process.version, rows:rows.length, fields:tpl.fields.length, results }))
