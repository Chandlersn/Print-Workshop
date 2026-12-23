'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const XLSX = require('xlsx')
const crypto = require('node:crypto')
const { rmDeep } = require('./helpers/rm.cjs')
const tmp = fs.mkdtempSync(path.join(__dirname, '.tmp-workflow-'))
const dataDir = process.env.PRINTPRESS_DATA_DIR = path.join(tmp, 'data')
const assetDir = process.env.PRINTPRESS_ASSET_DIR = path.join(tmp, 'external')
fs.mkdirSync(dataDir)
fs.mkdirSync(assetDir)
const mod = name => require('../electron/' + name + '.cjs')
const dataset = mod('dataset'), api = mod('api'), print = mod('print')
const { fitField } = mod('field-fit')
const { resolveReprintScope } = require('../src/lib/print-scope.cjs')
const { createReview, reviewBatch, reviewCsv } = require('../src/lib/batch-review.cjs')
const png = fs.readFileSync(path.join(__dirname, 'fixtures/tiny.png'))
const csv = path.join(tmp, 'update.csv')
const destination = path.join(tmp, 'copies')
fs.mkdirSync(destination)

async function printedFieldChanges() {
  const grid = [['姓名','票号','发票','备注'], ...Array.from({ length:8 }, (_,i) =>
    ['林 小明', 'T' + i, i >= 3 && i <= 5 ? '否' : '是', '内部资料'])]
  const { id } = dataset.createDemoDataset(grid, '入场券名单', new Set(['姓名','票号']))
  const ids = dataset.getDataset(id).recordIds
  const tpl = mod('templates').saveTemplate({ datasetId:id, name:'入场券', pageSize:{id:'custom',w:90,h:65},
    fields:[
      {column:'姓名',x:10,y:10,fontSize:14,fitMode:'shrink'},
      {column:'票号',x:50,y:20,kind:'qr',qrPrefix:'编号-',when:{column:'发票',op:'eq',value:'是'}},
    ] })
  const build = rows => print.buildBatchHtml(id, tpl.id, rows, {forBatches:true})
  const before = build(null)
  const save = built => print.createJob(mod('print-history').outputRecord('pdf', built, {datasetId:id,templateId:tpl.id}))
  const full = save(before), partial = save(build([0,1,2,4]))
  assert.equal(full.contentVersion, 2)
  assert.doesNotMatch(JSON.stringify(before.historyRows), /内部资料|林 小明|编号-/)
  const smart = () => api.call('job:historyScope', { smart:true, datasetId:id, templateId:tpl.id, mode:'pdf' })
  const details = job => api.call('job:historyScope', { id:job.id, changesOnly:true, withDetails:true })
  const edit = (index, key, value) => dataset.updateCell(id,index,key,value)
  edit(0,'备注','仅资料')
  edit(1,'姓名','周宁')
  edit(2,'票号','新票号')
  edit(3,'发票','是')
  edit(4,'票号','未显示的票号')
  edit(5,'发票','待定')
  edit(6,'票号',' T6 ')
  edit(7,'姓名','林   小明')
  const after = build(null)
  const selectionIds = [ids[1],ids[2],ids[3]], dataOnly = [ids[0],...ids.slice(4)]
  for (let i = 0; i < ids.length; i++) {
    const range = {start:i,end:i+1}
    assert.equal(before.renderBatch(range) !== after.renderBatch(range),selectionIds.includes(ids[i]),'单人成品第 ' + (i+1) + ' 行')
  }
  assert.deepEqual(print.historyScope(full.id,true),selectionIds,'只选实际显示的文字、二维码和条件显隐变更')
  assert.deepEqual(await details(full),{ selectionIds, dataOnly })
  assert.deepEqual(await details(partial),{ selectionIds:ids.slice(1,3), dataOnly:[ids[0],ids[4]] })
  assert.deepEqual((await smart()).changed,selectionIds)
  assert.deepEqual((await smart()).dataOnly,dataOnly)
  // 最新一条只覆盖第 1 人且仅有旧版的版式和照片摘要，仍需按整行核对。
  const legacy = print.createJob({ datasetId:id,templateId:tpl.id,mode:'pdf',recordCount:1,partial:true,
    historyRows:before.historyRows.slice(0,1).map(([key,row,front]) => [key,row,front.slice(0,2)]) })
  assert.equal(legacy.contentVersion,1)
  assert.deepEqual(await details(legacy),{selectionIds:[ids[0]],dataOnly:[]})
  const mixed = await smart()
  assert.equal(mixed.legacyFields,1)
  assert.deepEqual(mixed.changed,ids.slice(0,4))
  assert.deepEqual(mixed.dataOnly,ids.slice(4))
  assert.throws(() => print.readHistoryRows({...full,contentVersion:1}),/校验失败/)
  console.log('PASS 按实际成品筛选字段变更、未显示内容单列、部分范围与混合版本核对')
}

async function reprintSnapshots() {
  const { id }=dataset.createDemoDataset([['姓名','证号'],['同名','01'],['同名','02']],'补打测试',new Set(['姓名','证号']))
  const ds=dataset.getDataset(id)
  const make=(name,column)=>mod('templates').saveTemplate({datasetId:id,name,pageSize:{id:'custom',w:90,h:65},
    fields:[{column,x:20,y:20,fontSize:14}]})
  const a=make('正面','姓名'),b=make('背面','证号')
  const back=print.buildBatchHtml(id,b.id,null,{forBatches:true,mirror:'x'})
  const paired=print.buildBatchHtml(id,a.id,null,{forBatches:true,back})
  const job=print.createJob({datasetId:id,templateId:a.id,duplex:{edge:'longEdge',backTemplateId:b.id},recordCount:2,
    mode:'pdf',historyRows:paired.historyRows,snapshotHtml:paired.snapshotHtml})
  const check=templateId=>api.call('job:historyScope',{smart:true,datasetId:id,templateId,mode:'pdf'})
  const select=()=>api.call('job:historyScope',{id:job.id,changesOnly:true})
  assert.deepEqual(await select(),[])
  dataset.updateCell(id,0,'证号','03')
  assert.deepEqual((await check(a.id)).dataOnly,[ds.recordIds[0]],'只改背面文字，正面单独核对为资料变更')
  assert.deepEqual((await check(b.id)).changed,[ds.recordIds[0]])
  assert.deepEqual(await select(),[ds.recordIds[0]],'按双面历史核对时背面文字变更需要补打')
  dataset.updateCell(id,0,'证号','01')
  mod('templates').saveTemplate({...b,name:'只改模板名',editorGuides:[{id:'line',axis:'x',position:15}]})
  assert.deepEqual((await check(b.id)).changed,[],'模板改名和参考线无需补打')
  mod('templates').saveTemplate({...b,fields:[{...b.fields[0],x:35}]})
  assert.deepEqual((await check(b.id)).reasons.layout,ds.recordIds)
  assert.deepEqual((await check(a.id)).changed,[],'单独核对正面时不混入背面变化')
  assert.deepEqual(await select(),ds.recordIds,'按双面历史核对会覆盖背面版式变化')
  const old=print.createJob({datasetId:id,templateId:b.id,mode:'pdf',recordCount:2,
    historyRows:paired.historyRows.map(row=>row.slice(0,2)),snapshotHtml:'<div>legacy</div>'})
  assert.equal((await check(b.id)).legacy,2)
  assert.deepEqual(print.historyScope(old.id,true),[])
  dataset.updateCell(id,1,'姓名','改名')
  assert.deepEqual(print.historyScope(old.id,true),[ds.recordIds[1]])
  const scopePath=path.join(dataDir,path.dirname(job.snapshot),'scope.json')
  const changed=JSON.parse(fs.readFileSync(scopePath,'utf8'))
  changed[1][3][0]='1'.repeat(64)
  fs.writeFileSync(scopePath,JSON.stringify(changed))
  await assert.rejects(select(),/校验失败/)
  console.log('PASS 正反面独立比对、双面历史合并、旧摘要降级、篡改拦截')
}

async function main() {
  const grid = [['编号','姓名','备注'], ['001','小青','保留'], ['002','阿兰','原值'], ['003','小新','备注']]
  const { id } = dataset.createDemoDataset(grid, '名单', new Set(['姓名','编号']))
  const original = dataset.getDataset(id)
  const tpl = mod('templates').saveTemplate({ name:'工作证', datasetId:id, pageSize:{ id:'a4-portrait', w:210, h:297 },
    fields:[{ column:'姓名', label:'姓名', x:20, y:20, fontSize:18, fitMode:'shrink', boxWidth:12 }] })
  // 同一份名单分别保存全量和部分任务，比较更新后两者的补打范围。
  function saveOriginalJob(built) {
    return print.createJob({
      templateId:tpl.id, datasetId:id, recordCount:built.recordCount, totalRows:original.rows.length,
      partial:built.scope.partial, selection:built.selection, selectionIds:built.selectionIds,
      historyRows:built.historyRows, snapshotHtml:built.snapshotHtml,
    })
  }
  const built = print.buildBatchHtml(id, tpl.id, null, { forBatches:true })
  const job = saveOriginalJob(built)
  const partialJob = saveOriginalJob(print.buildBatchHtml(id, tpl.id, [0,1], { forBatches:true }))
  const xlsx = path.join(tmp,'new.xlsx'), workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['仅作封面']]), '封面')
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['新表'],grid[0], ['002','阿蓝',''],['001','小青','保留'], ['004','阿甲','']]), '新表')
  XLSX.writeFile(workbook,xlsx)
  const params = { datasetId:id, key:'编号', filePath:xlsx, sheet:'新表', headerRow:1 }
  const preview = dataset.mergeFile(params)
  assert.deepEqual([preview.modified,preview.added,preview.absent,preview.unchanged],[1,1,1,1])
  assert.deepEqual(dataset.getDataset(id), original)
  dataset.mergeFile({ ...params, snapshot:preview.snapshot },true)
  const changed = dataset.getDataset(id)
  assert.deepEqual(changed.recordIds.slice(0,3), original.recordIds)
  assert.equal(changed.rows[1]['备注'],'原值')
  assert.equal(changed.rows[1]['姓名'],'阿蓝')
  assert.deepEqual(changed.lastMerge.ids,[original.recordIds[1],changed.recordIds[3]])
  assert.deepEqual(print.historyScope(job.id, true), changed.lastMerge.ids)
  const candidates = mode => api.call('job:historyScope', { smart:true, datasetId:id, templateId:tpl.id, mode })
  assert.deepEqual(await candidates('pdf'), { missing:[changed.recordIds[3]], changed:[changed.recordIds[1]],
    uncertain:[], checked:2, skipped:0 })
  assert.deepEqual((await candidates('print')).missing,changed.recordIds)
  saveOriginalJob(print.buildBatchHtml(id, tpl.id, [1], { forBatches:true }))
  assert.deepEqual((await candidates('all')).changed,[])
  print.createJob({ templateId:tpl.id, datasetId:id, mode:'images', recordCount:4, status:'canceled',
    completedCount:1, historyRows:changed.recordIds.map(key => [key,'']) })
  assert.deepEqual((await candidates('images')).uncertain,changed.recordIds.slice(0,1))
  assert.deepEqual((await candidates('images')).missing,changed.recordIds.slice(1))
  assert.deepEqual(print.historyScope(partialJob.id, true), [original.recordIds[1]], '部分任务只选原范围内的修改，排除新增人员')
  const history = { ...job, selectionIds:print.historyScope(job.id, false) }
  assert.deepEqual(history.selectionIds, original.recordIds)
  const archiveHtml = fs.readFileSync(path.join(dataDir, job.snapshot), 'utf8')
  assert.match(archiveHtml, /阿兰/)
  assert.doesNotMatch(archiveHtml, /阿蓝|阿甲/)
  const reprint = resolveReprintScope(history, changed.recordIds)
  const currentHtml = print.buildBatchHtml(id, tpl.id, reprint.rows).html
  assert.match(currentHtml, /阿蓝/)
  assert.doesNotMatch(currentHtml, /阿兰|阿甲/)
  assert.deepEqual(resolveReprintScope(history, [...changed.recordIds].reverse()).rows,[1,2,3])
  assert.ok(resolveReprintScope(history,changed.recordIds.slice(1)).reason)
  assert.ok(resolveReprintScope({ partial:false,recordCount:3 },changed.recordIds).reason)
  const thousand = Array.from({ length: 1000 }, (_, i) => 'row-' + i)
  const expanded = [...thousand, 'a','b','c'].reverse()
  assert.deepEqual(resolveReprintScope({ partial:false,recordCount:1000,selectionIds:thousand }, expanded).rows,
    thousand.map((_,i) => i + 3))
  assert.throws(() => dataset.mergeFile({ ...params,snapshot:preview.snapshot },true),/变化/)
  const patch = { datasetId:id,key:'编号',filePath:csv }
  fs.writeFileSync(csv,'编号,姓名\n001,张\n001,李')
  assert.throws(() => dataset.mergeFile(patch),/重复/)
  fs.writeFileSync(csv,'编号,姓名\n,张')
  assert.throws(() => dataset.mergeFile(patch),/为空/)
  fs.writeFileSync(csv,'编号,姓名\n001,张')
  const pending = dataset.mergeFile(patch)
  fs.writeFileSync(csv,'编号,姓名\n001,李')
  assert.throws(() => dataset.mergeFile({ ...patch,snapshot:pending.snapshot },true),/变化/)
  console.log('PASS Excel 按指定工作表更新、CSV 漂移保护、千人全量与变更补打')

  const f = { column:'姓名', x:10, y:10, fontSize:20, fitMode:'shrink', minFontSize:8, boxWidth:20 }
  const fit = fitField(f,'四字姓名',100,70)
  assert.ok(fit.size < 20 && fit.size >= 8 && !fit.overflow)
  const wrap = { ...f, fitMode:'wrap',maxLines:2, tracking:.2 }
  assert.equal(fitField(wrap,'四字姓名',100,70).lines.length,2)
  assert.equal(fitField(f,'超长'.repeat(25),100,70).overflow,true)
  assert.ok(fitField({ ...f,direction:'vertical',boxHeight:30 },'四字姓名',100,70).size < 20)
  const html = mod('render-engine').buildHtml({ pageSize:{ id:'custom',w:100,h:70 },fields:[wrap] },[{ 姓名:'四字姓名' }])
  assert.match(html,/四字<br>姓名/)
  assert.match(html,/letter-spacing:0.2pt/)
  const review = reviewBatch({ ...changed, rows:[...changed.rows, changed.rows[0]] },{ fields:[f,{ ...f,column:'编号' }] },[0,3,4],
    { itemSize:{ w:100,h:70 },issues:[{ rowIndex:3,status:'missing' }],warnings:[],blankPhotoRows:[] },'编号', line => line.length * 100)
  assert.equal(review.problems.filter(p => p.kind==='重复').length,2)
  assert.ok(review.problems.some(p => p.kind==='重叠'))
  assert.ok(review.problems.some(p => p.kind==='照片' && p.row===3))
  assert.ok(reviewCsv([{ row:1,key:'=BAD',kind:'重复',message:'"a"' }]).includes("'=BAD"))
  const input = { ...changed, rows:[...changed.rows, changed.rows[0]] }
  const layout = { fields:[f, { ...f,column:'编号' }] }
  const photo = { itemSize:{ w:100,h:70 }, issues:[], warnings:[], blankPhotoRows:[3] }
  let measures = 0
  const scan = createReview(input, layout, [0,3,4], photo, line => { measures++; return line.length * 100 })
  assert.equal(scan.advance(2),2)
  assert.throws(() => scan.result(''),/尚未完成/)
  assert.equal(scan.advance(2),3)
  const probes = measures
  for (const key of ['','编号','姓名','']) {
    assert.deepEqual(scan.result(key),reviewBatch(input,layout,[0,3,4],photo,key,line => line.length * 100))
  }
  assert.equal(measures, probes)
  assert.ok(probes > 0 && probes < 6)
  console.log('PASS 文字适配、模板渲染、分段预检、切换查重不重复测宽、报告转义')

  const config = { datasetId:id, templateId:tpl.id, field1:'编号', field2:'姓名', outputDir:path.join(tmp,'images') }
  let rendered = 0
  const ctx = { allowWrite:true, printer:{ async exportPng(_, file) {
    if (++rendered === 4) throw Error('模拟中断')
    fs.writeFileSync(file,png)
    return { path:file, bytes:png.length }
  } } }
  await assert.rejects(api.call('print:exportImages', config, ctx),/模拟中断/)
  const [journal] = api.call('print:pendingImages',{},ctx)
  assert.equal(journal.count,3)
  // Simulate termination between publishing the last file and committing the
  // final journal line, including a torn UTF-8 character at the tail.
  const log = path.join(dataDir,'image-resume',journal.id + '.jsonl')
  const events = fs.readFileSync(log,'utf8').trimEnd().split('\n')
  assert.deepEqual(JSON.parse(events.pop()).slice(0,2),[2,null])
  const swapped = JSON.parse(events.at(-1))
  swapped[0] = 3
  fs.writeFileSync(log,[...events.slice(0,-1),JSON.stringify(swapped)].join('\n') + '\n')
  await assert.rejects(api.call('print:resumeImages',{ id:journal.id },ctx),/记录校验失败/)
  assert.equal(api.call('print:pendingImages',{},ctx)[0].invalid,true)
  assert.equal(rendered,4)

  // Old 0.9 records lack per-event checksums. Still require a matching filename.
  const legacyHeader = JSON.parse(events[0])
  delete legacyHeader.config.eventVersion
  legacyHeader.checksum = crypto.createHash('sha256').update(JSON.stringify(legacyHeader.config)).digest('hex')
  const oldEvents = events.slice(1).map(s => JSON.parse(s).slice(0,-1))
  const legacyLog = () => [legacyHeader,...oldEvents].map(v => JSON.stringify(v)).join('\n') + '\n'
  oldEvents.at(-1)[0] = 3
  fs.writeFileSync(log,legacyLog())
  const resume = mod('image-resume')
  await resume.resume(journal.id, (p, data) => {
    const check = resume.begin(p,'',data.config.total,data.config.fingerprint,data)
    try { assert.throws(() => check.verified(3,'004','阿甲'),/不匹配/) } finally { check.close(false) }
  })
  oldEvents.at(-1)[0] = 2
  fs.writeFileSync(log,legacyLog())
  assert.equal(api.call('print:pendingImages',{},ctx)[0].count,2)
  assert.equal(mod('print-image-files').matchesImageName('王_甲 (12).jpg','王','甲','jpeg'),true)
  fs.writeFileSync(log,Buffer.concat([Buffer.from(events.join('\n') + '\n'),Buffer.from([0xe5,0xa7])]))
  const files = fs.readdirSync(config.outputDir).map(name => path.join(config.outputDir,name))
  fs.writeFileSync(files[0],Buffer.alloc(png.length,1))
  fs.unlinkSync(files[1])
  dataset.updateCell(id,1,'姓名','临时改名')
  await assert.rejects(api.call('print:resumeImages',{ id:journal.id },ctx),/变化/)
  dataset.updateCell(id,1,'姓名','阿蓝')
  const resumed = await api.call('print:resumeImages',{ id:journal.id },ctx)
  assert.equal(resumed.skipped,1)
  assert.equal(resumed.count,4)
  assert.equal(rendered,7)
  assert.ok(!fs.existsSync(log))
  assert.deepEqual(fs.readFileSync(files[0]),Buffer.alloc(png.length,1))
  assert.equal(fs.readdirSync(config.outputDir).length,5)
  assert.deepEqual(api.call('print:pendingImages',{},ctx),[])
  console.log('PASS 中断续出、输入变更拦截、同长度篡改、文件丢失、同名保留')

  const asset = mod('designs').importImageBytes({ name:'原件.png',base64:png.toString('base64') })
  const hash = asset.id.slice(6)
  const library = mod('asset-library')
  assert.equal(library.purgeOrphanOriginals([hash]).removed,1)
  const [item] = api.call('asset:trash',{},ctx)
  assert.equal(item.hash,hash)
  assert.throws(() => api.call('asset:erase',{ ids:[item.id],expiredOnly:true },ctx),/不足/)
  const originalPath = path.join(assetDir,hash+'.png')
  fs.writeFileSync(originalPath,'冲突')
  assert.throws(() => api.call('asset:restoreOriginal',{ id:item.id },ctx),/冲突/)
  assert.equal(fs.readFileSync(originalPath,'utf8'),'冲突')
  fs.unlinkSync(originalPath)
  api.call('asset:restoreOriginal',{ id:item.id },ctx)
  assert.deepEqual(fs.readFileSync(originalPath),png)
  assert.deepEqual(api.call('asset:trash',{},ctx),[])
  console.log('PASS 素材回收、30 天限制、恢复冲突、外置原件还原')

  const backup = mod('workspace-backup')
  const opts = { dataDir, assetDir, destination,version:'test' }
  const photoJob = print.createJob({ datasetId:id, templateId:tpl.id, recordCount:3,
    historyRows:built.historyRows, photoAssets:[asset.id],
    snapshotHtml:' '.repeat(65512) + '<img src="' + mod('photo-output').photoUrl(asset.id) + '">' })
  const bindings = path.join(dataDir,'photo-bindings.json')
  fs.writeFileSync(bindings, JSON.stringify([{ datasetId:id, files:[{ assetId:asset.id }, { error:'缺图' }] }]))
  const ctxGui = { ...ctx,app:{ version:'test' },dialog:{ openDirectory:async () => ({ filePaths:[destination] }) } }
  const phases = new Set()
  const cancellation = new AbortController()
  await assert.rejects(backup.backup({ ...opts, signal:cancellation.signal,
    progress(count, total, phase = 'copy') {
      phases.add(phase)
      if (phase === 'verify' && count === 0 && total) cancellation.abort()
    },
  }), /取消/)
  assert.deepEqual([...phases],['copy','verify'])
  assert.deepEqual(fs.readdirSync(destination),[])
  const running = api.call('app:workspaceBackup',{},ctxGui)
  assert.throws(() => api.call('asset:erase',{ ids:['bad'] },ctx),/备份/)
  const copy = await running
  assert.equal(copy.external,true)
  const source = copy.path
  const result = await backup.restore({ ...opts,source })
  await backup.verifyRestored(result)
  assert.deepEqual(fs.readFileSync(path.join(result.path,asset.path)),png)
  assert.deepEqual(fs.readFileSync(path.join(result.path,'datasets.json')),fs.readFileSync(path.join(dataDir,'datasets.json')))
  // Exercise the bootstrap switch entirely under the temporary user directory.
  const picks = [source, destination]
  const gui = { ...ctxGui,app:{ version:'test',userDataDir:path.join(tmp,'settings') },
    dialog:{ openDirectory:async () => ({ filePaths:[picks.shift()] }) } }
  delete process.env.PRINTPRESS_ASSET_DIR
  process.env.PRINTPRESS_EXPLICIT_DATA_DIR = ''
  const staged = await api.call('app:workspaceRestore',{},gui)
  assert.ok(staged.canSwitch)
  const foreign = path.join(staged.path,'added.txt')
  fs.writeFileSync(foreign,'changed')
  await assert.rejects(api.call('app:workspaceActivate',{},gui),/变化/)
  assert.ok(!fs.existsSync(gui.app.userDataDir))
  fs.unlinkSync(foreign)
  assert.ok((await api.call('app:workspaceActivate',{},gui)).needRestart)
  assert.equal(mod('data-dir').readCustomDataDir(gui.app.userDataDir),staged.path)
  process.env.PRINTPRESS_ASSET_DIR = assetDir
  fs.writeFileSync(path.join(source,'data','datasets.json'),'[]')
  await assert.rejects(backup.restore({ ...opts,source }),/变化|校验/)
  await assert.rejects(backup.backup({ ...opts,destination:dataDir }),/嵌套/)
  await assert.rejects(backup.backup({ ...opts,signal:AbortSignal.abort() }),/取消/)
  assert.deepEqual(dataset.getDataset(id).recordIds,changed.recordIds)
  assert.equal(fs.readdirSync(destination).length,3)
  console.log('PASS 排他备份、恢复验证、备份损坏与取消、原目录不变')

  const archive = path.join(dataDir,path.dirname(photoJob.snapshot),'photos',hash+'.png')
  assert.deepEqual(fs.readFileSync(archive),png)
  fs.writeFileSync(archive,Buffer.alloc(png.length))
  await assert.rejects(backup.backup(opts),/历史归档照片/)
  fs.unlinkSync(archive)
  await assert.rejects(backup.backup(opts),/历史归档照片/)
  fs.writeFileSync(archive,png)
  const historyFile = path.join(dataDir,'print-jobs.json')
  const jobs = fs.readFileSync(historyFile)
  fs.writeFileSync(historyFile,JSON.stringify([{ ...photoJob, snapshot:job.snapshot }]))
  await assert.rejects(backup.backup(opts),/归档路径/)
  fs.writeFileSync(historyFile,JSON.stringify([{ ...photoJob, recordCount:2 }]))
  await assert.rejects(backup.backup(opts),/历史人员范围/)
  fs.writeFileSync(historyFile,jobs)
  assert.equal(fs.readdirSync(destination).length,3)

  // Earlier backups could have internally consistent manifests without all the originals.
  // Reproduce that state while keeping a valid original in the live external pool.
  const legacy = await backup.backup(opts)
  const index = path.join(legacy.path,'printpress-backup.json')
  const { manifest } = JSON.parse(fs.readFileSync(index,'utf8'))
  const missing = 'assets/'+hash+'.png'
  fs.unlinkSync(path.join(legacy.path,missing))
  manifest.files = manifest.files.filter(file => file.path !== missing)
  const checksum = crypto.createHash('sha256').update(JSON.stringify(manifest)).digest('hex')
  fs.writeFileSync(index,JSON.stringify({ manifest,checksum }))
  await assert.rejects(backup.restore({ ...opts, source:legacy.path }),/名单照片/)
  assert.deepEqual(fs.readFileSync(originalPath),png)
  fs.writeFileSync(originalPath,Buffer.alloc(png.length))
  await assert.rejects(backup.backup(opts),/名单照片.*已改变/)
  fs.unlinkSync(originalPath)
  await assert.rejects(backup.backup(opts),/名单照片/)
  assert.equal(fs.readdirSync(destination).length,4)
  fs.writeFileSync(bindings,'[]')
  fs.unlinkSync(path.join(assetDir,hash+'.json'))
  const independent = await backup.backup({ ...opts, version:'0.9.0' })
  const manifestPath = path.join(independent.path,'printpress-backup.json')
  const before = fs.readFileSync(manifestPath)
  await assert.rejects(backup.restore({ ...opts, source:independent.path, version:'0.8.0' }),/版本不匹配/)
  const previous = [{ version:'0.9.0', path:independent.path }]
  for (const version of ['1.0.0', '1.0.1', '1.0.2', '1.0.3', '1.0.4', '1.0.5', '1.0.6', '1.3.0']) {
    const saved = await backup.backup({ ...opts, version })
    for (const older of previous) {
      const restored = await backup.restore({ ...opts, source:older.path, version })
      await backup.verifyRestored(restored)
      assert.deepEqual(fs.readFileSync(path.join(restored.path, path.relative(dataDir, archive))), png)
      await assert.rejects(backup.restore({ ...opts, source:saved.path, version:older.version }), /版本不匹配/)
    }
    previous.push({ version, path:saved.path })
  }
  assert.deepEqual(fs.readFileSync(manifestPath),before)
  console.log('PASS 归档照片跨块校验、人员范围、原件损坏、旧备份缺件隔离、独立快照恢复')
  await printedFieldChanges()
  await reprintSnapshots()
}
main().catch(err => { console.error(err); process.exitCode = 1 }).finally(() => rmDeep(tmp))
