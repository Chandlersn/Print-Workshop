'use strict'
const { run, open, click, action, tab, textButton, evaluate, wait, tmp, root } = require('./helpers/desktop-session.cjs')
const { nativeImage } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { saveJson } = require('../electron/store.cjs')
const templates = require('../electron/templates.cjs')
const print = require('../electron/print.cjs')
const printer = require('../electron/printer.cjs')
const rows = ['李明','李明','周宁','沈一然','赵晨','王晓雨','刘嘉怡','杨岚','陈远'].map((姓名,i) => ({
  姓名, 考号:'2026120' + (i + 1), 考场:i<5 ? '第一考场' : '第二考场', 备注:'未领取',
}))
const ids = rows.map(row => row.考号)
const out = path.join(root,'.workbuddy-ai','tmp','grid-records')

async function layout(label) {
  await click('.layout-picker .cs-trigger')
  await wait("!!document.querySelector('.cs-menu .cs-option-label')")
  await textButton('.cs-menu .cs-option-label', label)
}

async function capture(win, filename) {
  await evaluate(`Promise.all([...document.querySelectorAll('.canvas-cell img')].map(img=>img.decode()))
    .then(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true)))))`)
  fs.writeFileSync(path.join(out,filename),(await win.webContents.capturePage()).toPNG())
}

const readCells = () => evaluate(`[...document.querySelectorAll('.canvas-cell')].map(el => ({
  name:el.querySelector('.grid-field-0').textContent.trim(),
  code:el.querySelector('.grid-field-1').textContent.trim(),
  photo:el.querySelector('[data-photo-column]')?.getAttribute('src'),
  qr:el.querySelector('.qr-code')?.getAttribute('src'),
  room:[...el.querySelectorAll('.grid-field-3,.grid-field-4')].filter(e=>e.getClientRects().length).map(e=>e.textContent).join(''),
  y:el.getBoundingClientRect().top-document.querySelector('.canvas').getBoundingClientRect().top,
}))`)

run(async () => {
  fs.mkdirSync(out,{recursive:true})
  const datasetId='ds_tickets'
  const columns=Object.keys(rows[0]).map(key=>({key,alias:key,type:'text',printOn:true,filled:9}))
  const demo={id:'ds_example',name:'内置样例',source:{type:'demo'},columns:[...columns,{key:'奖项',printOn:true}],
    rows:[{姓名:'示例人员',考号:'0000',奖项:'一等奖'}],recordIds:['demo1']}
  saveJson('datasets', [{id:datasetId,name:'准考证名单',photoMatchColumn:'考号',columns,rows,recordIds:ids},demo])
  const photos=path.join(tmp,'photos')
  fs.mkdirSync(photos)
  ids.forEach((id,i)=>{
    // 合成不同颜色的头像，便于人工核对同名考生的照片归属。
    const pixels=Buffer.alloc(80*100*4,Buffer.from([248,244,238,255]))
    const ink=Buffer.from([175-i*11,85+i*8,36+i*16,255])
    for(let y=0;y<100;y++) for(let x=0;x<80;x++) {
      if ((x-40)**2+(y-34)**2<18**2 || (x-40)**2+(y-94)**2<35**2) ink.copy(pixels,4*(80*y+x))
    }
    fs.writeFileSync(path.join(photos,id+'.png'),nativeImage.createFromBitmap(pixels,{width:80,height:100}).toPNG())
  })
  const imported=await require('../electron/photo-library.cjs').importFolder({datasetId,column:'考号',folder:photos})
  assert.equal(imported.counts.matched,9)
  const design=require('../electron/designs.cjs').saveDesign({name:'准考证底图',artboard:{w:90,h:65},layers:[
    {id:'line',type:'rect',x:5,y:13,w:80,h:.5,fill:'#185c80',strokeWidth:0},
    {id:'title',type:'text',text:'准考证',x:5,y:4,w:30,h:7,fontSize:14,bold:true,color:'#153651'},
    {id:'remark',type:'text',text:'模拟考试    /    排版示例',align:'right',x:36,y:5,w:49,h:6,fontSize:9,color:'#32627e'},
    {id:'portrait',type:'image',variable:true,bindColumn:'考号',x:5,y:18,w:26,h:32.5,fit:'contain'},
    {id:'code',type:'text',text:'考号',x:36,y:31,w:10,h:6,fontSize:9,color:'#32627e'},
    {id:'room',type:'text',text:'考场',x:36,y:41,w:10,h:6,fontSize:9,color:'#32627e'},
    {id:'footer',type:'text',text:'请核对本人姓名、照片及考号',x:5,y:55,w:60,h:5,fontSize:8,color:'#526c80'},
  ]})
  const tpl=templates.saveTemplate({name:'八联准考证',datasetId,pageSize:{id:'custom',w:210,h:297},
    layout:{mode:'grid',itemW:90,itemH:65,showCutMarks:true},backgroundDesign:{id:design.id,revision:design.revision},
    fields:[{column:'姓名',x:40,y:28,fontSize:16,bold:true,color:'#153651'},
      {column:'考号',x:53,y:47,fontSize:11},{column:'考号',x:77,y:68,kind:'qr',qrSize:16},
      {column:'考场',x:53,y:62,fontSize:10,fitMode:'shrink',boxWidth:22,when:{column:'考场',op:'eq',value:'第一考场'}},
      {column:'考场',x:53,y:62,fontSize:10,color:'#976120',when:{column:'考场',op:'eq',value:'第二考场'}}]})
  const builtin={...tpl,id:'tpl_example',origin:'builtin',datasetId:demo.id,name:'内置考试',backgroundDesign:null,fields:tpl.fields.slice(0,2)}
  saveJson('templates',[tpl,builtin,{...builtin,id:'tpl_prize',name:'内置奖状',fields:[{...tpl.fields[0],column:'奖项'}]}])
  const win=await open(1440)
  await tab('模板')
  await wait("!!document.querySelector('.tpl-tabs button')")
  await textButton('.tpl-tabs button','常用')
  await wait("!!document.querySelector('.tpl-name')")
  await textButton('.tpl-name','八联准考证')
  await wait("document.querySelectorAll('.canvas-cell').length===8")
  await layout('单页')
  await wait("!document.querySelector('.canvas-cell') && !!document.querySelector('.field-box')")
  await layout('多联')
  await wait("document.querySelectorAll('.canvas-cell [data-photo-column]').length===8")
  const page1=await readCells()
  assert.deepEqual(page1.map(c=>c.code),ids.slice(0,8))
  assert.deepEqual(page1.map(c=>c.name),rows.slice(0,8).map(r=>r.姓名))
  assert.deepEqual(page1.map(c=>c.room),rows.slice(0,8).map(r=>r.考场))
  assert.equal(new Set(page1.map(c=>c.photo)).size,8)
  assert.equal(new Set(page1.map(c=>c.qr)).size,8)
  await capture(win,'page1.png')
  const drag=await evaluate(`(async () => {
    const names=[...document.querySelectorAll('.grid-field-0')]
    const offset=el=>el.getBoundingClientRect().left-el.closest('.canvas-cell').getBoundingClientRect().left
    const start=offset(names[0]), times=[]
    names[7].dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,clientX:300,clientY:60}))
    await Promise.resolve()
    let prev=start
    for (let i=0;i<100;i++){
      if (i%10===0) await new Promise(resolve=>setTimeout(resolve,0))
      const t=performance.now()
      window.dispatchEvent(new PointerEvent('pointermove',{clientX:i%2 ? 323 : 308,clientY:60}))
      await Promise.resolve()
      const next=offset(names[7])
      if (Math.abs(next-prev)<1 || Math.abs(offset(names[0])-next)>.1) throw Error('版式没有同步')
      prev=next
      times.push(performance.now()-t)
    }
    window.dispatchEvent(new PointerEvent('pointerup'))
    window.dispatchEvent(new KeyboardEvent('keydown',{key:'z',ctrlKey:true}))
    await Promise.resolve()
    if (Math.abs(offset(names[0])-start)>.1) throw Error('撤销后位置不一致')
    times.sort((a,b)=>a-b)
    return {medianMs:times[49],p95Ms:times[94]}
  })()`)
  console.log('TICKET_DRAG',JSON.stringify(drag))
  assert.deepEqual((await readCells()).map(c=>c.code),ids.slice(0,8))
  await action('grid-next')
  await wait("document.querySelectorAll('.canvas-cell').length===1 && !!document.querySelector('.canvas-cell [data-photo-column]')")
  const page2=await readCells()
  assert.equal(page2[0].code,ids[8])
  assert.ok(Math.abs(page1[0].y-page2[0].y)<.1,'尾页首格不居中漂移')
  assert.equal(new Set(page1.concat(page2).map(c=>c.photo)).size,9)
  await capture(win,'page2.png')
  await click('.hidden-grid-field')
  await wait("document.querySelector('[data-testid=field-rule-result]')?.textContent.includes('已隐藏')")
  assert.equal(await evaluate("document.querySelectorAll('.canvas-cell .field-box').length"),5)
  await action('grid-prev')
  await wait("document.querySelectorAll('.canvas-cell').length===8")
  await action('grid-next')
  await wait("document.querySelectorAll('.canvas-cell').length===1")
  await tab('打印中心')
  await wait("!!document.querySelector('.template-picker .cs-trigger')")
  await click('.template-picker .cs-trigger')
  await wait("!!document.querySelector('.template-picker .cs-option-label')")
  await textButton('.template-picker .cs-option-label','八联准考证 × 准考证名单')
  const preview = "document.querySelector('.preview-frame')?.contentDocument"
  await wait(preview+"?.querySelectorAll('.cell').length===8")
  const codes = "[...document.querySelectorAll('.cell')].map(el=>el.querySelectorAll('.pf')[1].textContent)"
  assert.deepEqual(await evaluate(codes.replace('document.',preview+'.')),ids.slice(0,8))
  await action('print-preview-next')
  await wait(preview+"?.querySelectorAll('.cell').length===1")
  assert.deepEqual(await evaluate(codes.replace('document.',preview+'.')),ids.slice(8))
  await tab('模板')
  await wait("document.querySelector('[data-testid=grid-page]')?.textContent.trim()==='2 / 2' && !!document.querySelector('.canvas-cell [data-photo-column]')")
  assert.deepEqual((await readCells()).map(c=>c.code),ids.slice(8))
  const built=print.buildBatchHtml(datasetId,tpl.id)
  assert.equal(built.pageCount,2)
  const output=await printer.loadHtml(built.html)
  try {
    assert.deepEqual(await output.webContents.executeJavaScript(codes),ids)
    assert.deepEqual(await output.webContents.executeJavaScript("[...document.querySelectorAll('.page')].map(p=>p.querySelectorAll('.cell').length)"),[8,1])
    assert.equal(await output.webContents.executeJavaScript(`new Set([...document.querySelectorAll('.cell img[data-photo-column]')]
      .filter(img=>img.complete && img.naturalWidth>0).map(img=>img.src)).size`),9)
    // 逐个解码送入 PDF 的矢量码，确保码的内容和本格考号完全相同。
    const qrImages=await output.webContents.executeJavaScript(`[...document.querySelectorAll('.cell [data-qr] svg')].map(svg=>{
      const c=document.createElement('canvas')
      c.width=c.height=svg.viewBox.baseVal.width*6
      const ctx=c.getContext('2d')
      ctx.fillStyle='white'
      ctx.fillRect(0,0,c.width,c.height)
      ctx.fillStyle='black'
      ctx.scale(6,6)
      ctx.fill(new Path2D(svg.querySelector('path').getAttribute('d')))
      return c.toDataURL()
    })`)
    const decode=require('jsqr')
    assert.deepEqual(qrImages.map(url=>{
      const image=nativeImage.createFromDataURL(url), {width,height}=image.getSize()
      return decode(new Uint8ClampedArray(image.toBitmap()),width,height)?.data
    }),ids)
    const pdf=await output.webContents.printToPDF({printBackground:true,preferCSSPageSize:true})
    assert.equal((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)||[]).length,2)
    fs.writeFileSync(path.join(out,'tickets.pdf'),pdf)
  } finally { output.destroy() }
  assert.equal(print.listJobs().length,0)
  const selected=print.buildBatchHtml(datasetId,tpl.id,[1,5,8])
  assert.equal(selected.pageCount,1)
  const subset=await printer.loadHtml(selected.html)
  try { assert.deepEqual(await subset.webContents.executeJavaScript(codes),[ids[1],ids[5],ids[8]]) }
  finally { subset.destroy() }
  await textButton('.tpl-tabs button','内置')
  await textButton('.tpl-name','内置奖状')
  await wait("document.querySelector('.cd-box')?.innerText.includes('放弃改动并打开')")
  await textButton('.cd-btn','放弃改动并打开')
  await wait("!!document.querySelector('dialog[open] select[data-source=奖项]')")
  assert.ok(await evaluate("document.querySelector('[data-testid=confirm-field-mapping]').disabled"),'准考证名单缺奖项列，不能直接套用')
  await action('cancel-field-mapping')
  await wait("!document.querySelector('[data-testid=field-mapping]') && document.querySelectorAll('.canvas-cell').length===1 && document.querySelector('.grid-field-0')?.textContent==='一等奖'")
  await textButton('.tpl-name','内置考试')
  await wait("document.querySelectorAll('.canvas-cell').length===8 && document.querySelector('.grid-field-1')?.textContent==='20261201'")
  assert.equal(templates.getTemplate(builtin.id).datasetId,demo.id,'原始内置模板仍绑定示例名单')
  console.log('GRID_RECORDS_OK 9 candidates, 8+1 tickets, distinct QR codes/photos, two PDF pages')

  const archive=print.buildBatchHtml(datasetId,tpl.id,null,{forBatches:true})
  const job=print.createJob({datasetId,templateId:tpl.id,templateName:tpl.name,mode:'pdf',recordCount:9,totalRows:9,
    historyRows:archive.historyRows,snapshotHtml:archive.snapshotHtml,photoAssets:archive.photoAssets})
  require('../electron/dataset.cjs').updateCell(datasetId,0,'姓名','李明甲')
  require('../electron/dataset.cjs').updateCell(datasetId,2,'备注','已领取')
  require('../electron/photo-overrides.cjs').set({datasetId,templateId:tpl.id,rowId:ids[0],layerId:'portrait',fit:'cover',focal:{x:.25,y:.7}})
  const source=imported.results.find(r=>r.rowIndex===5).assetId
  const replacement=imported.results.find(r=>r.rowIndex===6).assetId
  saveJson('photo-processing-singles',[{datasetId,column:'考号',rowId:ids[5],sourceAssetId:source,assetId:replacement}])
  assert.deepEqual(print.historyScope(job.id,true),[ids[0],ids[5]])
  await tab('打印中心')
  await wait("!!document.querySelector('[data-testid=open-smart]:enabled')")
  await action('open-smart')
  await wait("!!document.querySelector('[data-testid=smart-channel]')")
  await evaluate("(()=>{const el=document.querySelector('[data-testid=smart-channel]');el.value='pdf';el.dispatchEvent(new Event('change',{bubbles:true}))})()")
  await wait("document.querySelector('[data-testid=smart-select]')?.textContent.includes('· 2 人')")
  for (const [kind,count] of [['changed',1],['photo',2],['layout',0],['data-only',1]]) {
    assert.ok(await evaluate(`document.querySelector('[data-testid=pick-${kind}]').closest('.item').textContent.includes('· ${count} 人')`))
  }
  assert.ok(await evaluate("document.querySelector('[data-testid=pick-data-only]').closest('.item').textContent.includes('周宁')"))
  await action('smart-select')
  await wait(preview+"?.querySelectorAll('.cell').length===2")
  assert.deepEqual(await evaluate(codes.replace('document.',preview+'.')),[ids[0],ids[5]])
  await wait("document.querySelector('.history-trigger span')?.innerText === '1'")
  for (const [kind,expected] of [['data-only',[ids[2]]],['output',[ids[0],ids[5]]]]) {
    await click('.history-trigger')
    await textButton('.history-modal .row-actions button','选变更')
    await wait("!!document.querySelector('[data-testid=history-pick-data-only]')")
    await action('history-pick-' + kind)
    await wait(preview+"?.querySelectorAll('.cell').length===" + expected.length)
    assert.deepEqual(await evaluate(codes.replace('document.',preview+'.')),expected)
  }
  assert.equal(print.listJobs().length,1,'选人不触发实际出片')
  console.log('SMART_CONTENT_OK: text, photo framing, processed photo, separate selection of non-printing changes')

  // 51 条历史跨两页各选一条。确认前取消不写盘，确认后只删除这两个任务。
  await tab('数据')
  await wait("!!document.querySelector('td.cell')")
  const older = Array.from({length:50}, (_,i) => ({
    id:'job_older_' + i, datasetId, templateId:tpl.id, templateName:'旧任务' + i,
    recordCount:1, partial:true, selection:[0], selectionIds:[ids[0]], mode:'pdf', status:'ok',
  }))
  saveJson('print-jobs', [job, ...older])
  await tab('打印中心')
  await wait("document.querySelector('.history-trigger span')?.innerText === '51'")
  await click('.history-trigger')
  await wait("document.querySelectorAll('.history-modal tbody tr').length === 50")
  await click('.history-modal tbody input')
  await textButton('.history-modal .list-pager button','下一页')
  await wait("document.querySelectorAll('.history-modal tbody tr').length === 1")
  await click('.history-modal tbody input')
  await action('history-delete-selected')
  await wait("document.querySelector('.cd-box')?.innerText.includes('选中的 2 条')")
  await click('.cd-box .cd-btn')
  await wait("!document.querySelector('.cd-box')")
  assert.equal(print.listJobs().length,51)
  assert.ok(fs.existsSync(print.resolveSnapshot(job.id)))
  await action('history-delete-selected')
  await wait("!!document.querySelector('.cd-box .danger')")
  await click('.cd-box .danger')
  await wait("document.querySelectorAll('.history-modal tbody tr').length === 49 && document.querySelector('[data-testid=history-delete-selected]').disabled")
  assert.deepEqual(print.listJobs().map(j=>j.id), older.slice(0,-1).map(j=>j.id))
  assert.equal(fs.existsSync(path.join(process.env.PRINTPRESS_DATA_DIR,job.snapshot)),false)
  assert.ok(fs.existsSync(path.join(out,'tickets.pdf')))
  console.log('HISTORY_BATCH_OK 51 records, two pages, cancel and confirm, exported PDF preserved')
})
