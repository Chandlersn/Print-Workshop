'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { rmDeep } = require('./helpers/rm.cjs')
const root = fs.mkdtempSync(path.join(__dirname, '.tmp-projects-'))
const dataDir = process.env.PRINTPRESS_DATA_DIR = path.join(root, 'data')
process.env.PRINTPRESS_ASSET_DIR = ''
const api = require('../electron/api.cjs')
const store = require('../electron/store.cjs')
const dataset = require('../electron/dataset.cjs')
const templates = require('../electron/templates.cjs')
const { backup, restore, verifyRestored } = require('../electron/workspace-backup.cjs')
const version = require('../package.json').version
const list = () => api.call('project:list')
const write = (name, params) => api.call('project:' + name, params, { allowWrite:true })
const save = project => write('save', { project })
const task = ({ id, datasetId }) => ({ datasetId, templateId:id })
const field = { column:'姓名', x:25, y:10, fontSize:16 }

async function progressChecks() {
  const { selectTaskRows } = require('../electron/project-task.cjs')
  const print = require('../electron/print.cjs')
  const grid = [['姓名','编号','组别','备注'],['一','001','甲','初始'],['二','002','乙',''],['三','003','甲','']]
  const ds = dataset.createDemoDataset(grid,'训练营',new Set(['姓名','编号']))
  const make = name => templates.saveTemplate({ datasetId:ds.id, name, pageSize:'a4-portrait', fields:[field] })
  const cert = make('证书'), card = make('工牌')
  const when = { column:'组别', op:'eq', value:'甲' }
  const output = { mode:'pdf', dpi:600, format:'jpeg', quality:87, fields:['编号','姓名'] }
  const tasks = [{ ...task(cert), when, output },{ ...task(card), output:{ mode:'print' } }]
  const project = save({ name:'训练营材料', tasks })
  const review = () => api.call('project:review',{ id:project.id })
  function record(t, mode, rows, extra) {
    const built = print.buildBatchHtml(ds.id,t.id,rows,{forBatches:true})
    const job = require('../electron/print-history.cjs').outputRecord(mode,built,task(t))
    return print.createJob({ ...job, ...extra })
  }
  assert.deepEqual((await review()).total,{ total:5,done:0,pending:5,changed:0,uncertain:0 })
  record(cert,'pdf',[0])
  record(cert,'pdf',[2])
  record(card,'pdf',null)
  record(card,'print',[1],{ trial:true })
  record(card,'print',[2],{ status:'failed' })
  record(card,'print',[0])
  assert.deepEqual((await review()).total,{ total:5,done:3,pending:2,changed:0,uncertain:0 })
  dataset.updateCell(ds.id,0,'备注','仅资料')
  dataset.updateCell(ds.id,2,'姓名','新姓名')
  const check = await review()
  assert.deepEqual(check.total,{ total:5,done:2,pending:2,changed:1,uncertain:0 })
  assert.deepEqual(check.people[0].items,[{index:0,status:'done'},{index:1,status:'done'}])
  assert.deepEqual(check.people[1].items,[{index:1,status:'pending'}])
  assert.equal(check.people[2].items[0].status,'changed')
  assert.deepEqual(selectTaskRows(tasks[0],dataset.getDataset(ds.id),[check.people[2].rowId]),[2])
  for (const ids of [[],[check.people[1].rowId],['lost'],['a','a']])
    assert.throws(() => selectTaskRows(tasks[0],dataset.getDataset(ds.id),ids),/待办/)
  assert.throws(() => selectTaskRows({ ...tasks[0],when:{...when,value:'无'} },dataset.getDataset(ds.id)),/没有符合/)
  for (const patch of [{mode:'bad'},{dpi:200},{format:'tiff'},{fields:['姓名','姓名']},{fields:['姓名','缺列']},{quality:101}])
    assert.throws(() => save({ ...project,tasks:[{ ...tasks[0],output:{ ...output,...patch } }] }))
  assert.throws(() => save({ ...project,tasks:[{ ...tasks[0],when:{...when,column:'缺列'} }] }),/筛选列/)
  assert.throws(() => save({ ...project,tasks:[{ ...tasks[0],photo:{recipe:{},model:'bad'} }] }),/抠图/)
  const replace = to => write('copy',{ id:project.id,name:'下期',replacements:[{from:ds.id,to}] })
  const count = templates.listTemplates().length
  assert.throws(() => replace('wrong'),/筛选列/)
  assert.equal(templates.listTemplates().length,count)
  const copy = replace('new')
  assert.deepEqual(copy.tasks[0].output,output)
  assert.deepEqual(copy.tasks[0].when,when)
  assert.deepEqual((await api.call('project:review',{id:copy.id})).total,{total:2,done:0,pending:2,changed:0,uncertain:0})
  const legacy = print.createJob({ ...task(card), mode:'print', recordCount:1, partial:true,
    historyRows:[[check.people[1].rowId,require('../electron/print-history.cjs').rowDigest(dataset.getDataset(ds.id).rows[1])]], snapshotHtml:'旧存档' })
  assert.equal((await review()).tasks[1].uncertain,1)
  fs.writeFileSync(path.join(dataDir,path.dirname(legacy.snapshot),'scope.json'),'[]')
  assert.equal((await review()).tasks[1].uncertain,3)
  const preset = { recipe:{ width:256,height:320,cutout:true },model:'smart',items:{ shouldNeverCopy:true } }
  const image = save({ name:'样板',tasks:[{ ...task(cert),photo:preset }] })
  assert.equal(image.tasks[0].photo.items,undefined)
  const imageCopy = write('copy',{ id:image.id,name:'样板副本',replacements:[{from:ds.id,to:'new'}] })
  assert.deepEqual(imageCopy.tasks[0].photo,image.tasks[0].photo)
  assert.equal((await api.call('project:review',{id:imageCopy.id})).tasks[0].photoPending,true)
  assert.equal(require('../electron/photo-processing.cjs').current('new'),null)
  console.log('PASS 复用任务规则、筛选与命名列校验、按人员合并出片、旧档和破损证据、照片规则隔离')
}

async function run() {
  assert.deepEqual(list(), [])
  for (const op of ['save', 'delete', 'copy']) {
    assert.throws(() => api.call('project:' + op, {}), { code:'WRITE_FORBIDDEN' })
  }
  const empty = save({ name:' 新建 ', tasks:[] })
  assert.equal(empty.name, '新建')
  assert.throws(() => save({ ...empty, name:' ' }), /名称/)
  assert.throws(() => save({ ...empty, tasks:[{}] }), /名单和模板/)
  write('delete', { id:empty.id })
  assert.throws(() => save(empty), /已不存在/)
  assert.deepEqual(list(), [])

  store.saveJson('datasets', ['old','new','staff','wrong'].map(id => ({
    id, name:'同名名单', recordIds:['r-' + id],
    columns:[{ key:'姓名', printOn:true }, { key:'编号', printOn:true }, ...(id === 'wrong' ? [] : [{ key:'组别' }])],
    rows:[{ 姓名:id === 'new' ? '新成员' : '原成员', 编号:'001', 组别:'甲' }],
  })))
  const first = templates.saveTemplate({ name:'证书', datasetId:'old', pageSize:'a4-portrait', fields:[field] })
  templates.markLegacyBuiltinTemplates([first.id])
  const staff = templates.saveTemplate({ name:'证书', datasetId:'staff', pageSize:'a4-portrait', fields:[field] })
  const last = templates.saveTemplate({ name:'桌牌', datasetId:'old', pageSize:'a4-portrait',
    fields:[{ ...field, kind:'qr', column:'编号', when:{ column:'组别', op:'eq', value:'甲' } }] })
  const tasks = [task(first), task(staff), task(last)]
  assert.equal(templates.matchDataset(last.id, 'new').ok, true, '条件列无需开启印')
  assert.equal(templates.matchDataset(last.id, 'wrong').ok, false)
  assert.throws(() => templates.rebindDataset(last.id, 'wrong'), /显示条件/)
  assert.equal(templates.getTemplate(last.id).datasetId, 'old')
  const project = save({ name:'校庆', tasks:[...tasks, { ...task(first), name:'不保存' }] })
  assert.deepEqual(project.tasks, tasks)
  assert.deepEqual(list(), [project])
  const edited = save({ ...project, name:'第一届', tasks:tasks.slice().reverse() })
  assert.equal(edited.createdAt, project.createdAt)
  assert.deepEqual(edited.tasks, tasks.slice().reverse())
  assert.throws(() => save({ name:'错配', tasks:[{ ...task(first), datasetId:'staff' }] }), /重新选择/)
  save(project)
  const unchanged = write('copy', { id:project.id, name:'共用模板' })
  assert.notEqual(unchanged.id, project.id)
  assert.deepEqual(unchanged.tasks, tasks)
  console.log('PASS 项目读写权限、增删改、同名名单、排序去重和共用原任务')

  const copy = (to, id = project.id) => write('copy', { id, name:'第二届', replacements:[{ from:'old', to }] })
  const before = store.loadJson('templates')
  const beforeProjects = list()
  assert.throws(() => copy('wrong'), /显示条件/)
  dataset.setColumnPrint('new', '编号', false)
  assert.throws(() => copy('new'), /编号/)
  dataset.setColumnPrint('new', '编号', true)
  assert.throws(() => copy('missing'), /名单/)
  assert.throws(() => write('copy', { id:project.id, name:'冲突', replacements:[
    { from:'old', to:'new' }, { from:'old', to:'staff' },
  ] }), /只能指定一次/)
  assert.deepEqual(store.loadJson('templates'), before)
  assert.deepEqual(list(), beforeProjects)

  const rename = fs.renameSync
  try {
    fs.renameSync = (from, to) => {
      if (to === path.join(dataDir, 'projects.json')) throw Object.assign(Error('项目写入失败'), { code:'ENOSPC' })
      return rename(from, to)
    }
    assert.throws(() => copy('new'), /磁盘空间/)
  } finally { fs.renameSync = rename }
  assert.deepEqual(store.loadJson('templates'), before)
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'templates.json.bak'), 'utf8')), before)
  assert.deepEqual(list(), beforeProjects)
  console.log('PASS 最后一份模板字段、条件校验失败和项目写入失败均未留下新模板')

  const next = copy('new')
  assert.deepEqual(next.tasks[1], tasks[1])
  assert.equal(templates.listTemplates().length, before.length + 2)
  for (const i of [0, 2]) {
    const clone = templates.getTemplate(next.tasks[i].templateId)
    assert.equal(clone.origin, 'user')
    assert.equal(clone.datasetId, 'new')
    assert.equal(clone.name, '第二届 · ' + before[i].name)
    assert.deepEqual(clone.fields, before[i].fields)
  }
  assert.deepEqual(store.loadJson('templates').slice(0, before.length), before)
  assert.match(api.call('print:generate', next.tasks[0]).html, /新成员/)
  assert.match(api.call('print:generate', project.tasks[0]).html, /原成员/)
  assert.deepEqual(api.call('job:list'), [])
  write('delete', { id:next.id })
  assert.equal(templates.listTemplates().length, before.length + 2)
  assert.equal(dataset.getDataset('new').rowCount, 1)

  const design = require('../electron/designs.cjs').saveDesign({ name:'照片', artboard:{ w:90, h:60 },
    layers:[{ id:'head', type:'image', variable:true, bindColumn:'原配图列', x:0, y:0, w:30, h:40 }] })
  const portrait = templates.saveTemplate({ name:'照片证件', datasetId:'old', pageSize:{ id:'custom', w:90, h:60 },
    fields:[field], backgroundDesign:{ id:design.id, revision:design.revision } })
  const photos = save({ name:'配图', tasks:[task(portrait)] })
  assert.throws(() => copy('new', photos.id), /配图列/)
  dataset.setPhotoMatchColumn('new', '编号')
  const copied = copy('new', photos.id)
  assert.deepEqual(templates.getTemplate(copied.tasks[0].templateId).backgroundDesign, portrait.backgroundDesign)
  console.log('PASS 模板按需另存、使用新名单预览、内置原件保留、配图与底图版本核对')

  templates.rebindDataset(last.id, 'new')
  assert.throws(() => copy('new'), /修复原项目/)
  assert.deepEqual(save({ ...project, name:'可修复' }).tasks, tasks)
  const destination = path.join(root, 'backups')
  fs.mkdirSync(destination)
  const saved = await backup({ dataDir, destination, version })
  const result = await restore({ dataDir, source:saved.path, destination, version })
  await verifyRestored(result)
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(result.path, 'projects.json'), 'utf8')), list())
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(result.path, 'templates.json'), 'utf8')), store.loadJson('templates'))
  const migrated = path.join(root, 'migrated')
  require('../electron/data-dir.cjs').copyDirSync(dataDir, migrated, { exclusive:true })
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(migrated, 'projects.json'), 'utf8')), list())
  await progressChecks()
  store.saveJson('projects', [project, project])
  await assert.rejects(backup({ dataDir, destination, version }), /项目清单/)
  console.log('PASS 失效任务保留、备份与恢复、数据目录迁移、损坏项目清单拦截')
}

run().catch(error => { console.error(error); process.exitCode = 1 }).finally(() => rmDeep(root))
