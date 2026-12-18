'use strict'
// 合成含大量部分选行的旧索引。仅在临时目录测量读取、跨进程序列化和删除元数据。
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { performance } = require('node:perf_hooks')
const { rmDeep } = require('./helpers/rm.cjs')
const tmp = process.env.PRINTPRESS_DATA_DIR = fs.mkdtempSync(path.join(__dirname, '.tmp-history-bench-'))
delete process.env.PRINTPRESS_ASSET_DIR
const api = require('../electron/api.cjs')
const { saveJson } = require('../electron/store.cjs')
const old = process.argv.includes('--legacy')
const count = 80, selected = 3000, remove = 20
const selection = Array.from({length:selected}, (_, i) => i * 2)
const jobs = Array.from({length:count}, (_,i) => ({
  id:'job_history_' + i, datasetId:'ds_'+(i%5), templateId:'tpl_card', templateName:'测试卡片',
  mode:'pdf', partial:true, status:'ok', recordCount:selected, totalRows:selected*2, selection,
  selectionIds:selection.map(n=>'record_'+String(n).padStart(8,'0')), createdAt:'2026-12-18',
}))
async function run() {
  saveJson('print-jobs', jobs)
  const timings = []
  let result
  for (let i=0;i<12;i++) {
    const t=performance.now()
    result=structuredClone(await api.call('job:list', old ? {} : {compact:true}))
    timings.push(performance.now()-t)
  }
  const first=timings.shift()
  assert.equal(result.length,count)
  if (!old) assert.ok(result.every(job=>!job.selection && !job.selectionIds))
  const ids=jobs.slice(0,remove).map(job=>job.id)
  const start=performance.now()
  if (old) {
    for (const id of ids) await api.call('job:delete',{id},{allowWrite:true})
  } else {
    const r=await api.call('job:deleteBatch',{ids},{allowWrite:true})
    assert.equal(r.deleted,remove)
  }
  const elapsed=performance.now()-start
  assert.deepEqual(api.call('job:list',{}).map(item=>item.id),jobs.slice(remove).map(item=>item.id))
  console.log(JSON.stringify({count,selected,remove,firstMs:+first.toFixed(2),
    medianMs:+timings.sort((a,b)=>a-b)[5].toFixed(2),payloadBytes:Buffer.byteLength(JSON.stringify(result)),deleteMs:+elapsed.toFixed(2)}))
}
run().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>rmDeep(tmp))
