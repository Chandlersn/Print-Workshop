'use strict'
// node test/workspace-rehearsal.cjs [source app.asar] [target app.asar]
// Three fresh Electron processes. The export only receives the restored path.
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const assert = require('node:assert/strict')
const count = 500
const digest = b => crypto.createHash('sha256').update(b).digest('hex')
const project = path.resolve(__dirname, '..')
if (!process.versions.electron) {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'pp-rehearsal-'))
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (/^PRINTPRESS_|^ELECTRON_RUN_AS_NODE$|^NODE_OPTIONS$/i.test(key)) delete env[key]
  const [source, target] = process.argv.slice(2).map(p => path.resolve(p))
  for (const step of ['source','restore','output']) {
    const appDir = (step === 'source' ? source : target) || project
    const r = require('node:child_process').spawnSync(require('electron'),[__filename,step,root,appDir],{
      env, stdio:'inherit', windowsHide:true, timeout:300000,
    })
    if (r.error || r.status !== 0) throw r.error || Error(step + ' failed in ' + root)
  }
  require('./helpers/rm.cjs').rmDeepSafe(root)
} else {
  const { app, protocol, session, nativeImage } = require('electron')
  const [step, root, appDir] = process.argv.slice(2)
  const state = path.join(root,'state.json')
  const saved = step === 'source' ? {} : JSON.parse(fs.readFileSync(state,'utf8'))
  const dataDir = process.env.PRINTPRESS_DATA_DIR = step === 'output' ? saved.restored : path.join(root,step)
  const assetDir = step === 'source' ? path.join(root,'external') : ''
  process.env.PRINTPRESS_ASSET_DIR = assetDir
  const destination = path.join(root,'copies')
  const version = require(path.join(appDir,'package.json')).version
  const mod = name => require(path.join(appDir,'electron',name + '.cjs'))
  const start = Date.now()
  app.setPath('userData',path.join(root,'profile-' + step))
  app.disableHardwareAcceleration()
  app.commandLine.appendSwitch('disable-gpu')
  app.commandLine.appendSwitch('in-process-gpu')
  app.on('window-all-closed', () => {})
  protocol.registerSchemesAsPrivileged([{ scheme:'pp', privileges:{ standard:true,secure:true,supportFetchAPI:true,corsEnabled:true } }])
  async function run() {
    fs.mkdirSync(dataDir,{ recursive:true })
    mod('media-protocol').registerMediaProtocol(session.defaultSession)
    const backup = mod('workspace-backup')
    if (step === 'source') {
      const folder = path.join(root,'photos')
      for (const dir of [folder,assetDir,destination]) fs.mkdirSync(dir)
      const rows = [['编号','姓名']]
      const hashes = []
      for (let i = 0; i < count; i++) {
        const id = 'P'+String(i+1).padStart(4,'0')
        const pixels = Buffer.alloc(360*480*4, Buffer.from([i%256,Math.floor(i/256)*120,145,255]))
        const image = nativeImage.createFromBitmap(pixels,{ width:360,height:480 }).toPNG()
        hashes.push(digest(image))
        fs.writeFileSync(path.join(folder,id+'.png'),image)
        rows.push([id,'参会人'+(i+1)])
      }
      assert.equal(new Set(hashes).size,count)
      const dataset = mod('dataset')
      const { id } = dataset.createDemoDataset(rows,'验收名单',new Set(rows[0]))
      dataset.setPhotoMatchColumn(id,'编号')
      const result = await mod('photo-library').importFolder({ datasetId:id,column:'编号',folder })
      assert.equal(result.counts.matched,count)
      const design = mod('designs').saveDesign({ name:'验收底图',artboard:{ w:90,h:60 },assets:{},
        layers:[{ id:'portrait',type:'image',variable:true,bindColumn:'编号',x:5,y:5,w:34,h:50,fit:'contain' }],
      })
      const tpl = mod('templates').saveTemplate({
        name:'跨版本证件',datasetId:id,pageSize:{ id:'custom',w:90,h:60 },
        backgroundDesign:{ id:design.id,revision:design.revision },
        fields:[{ column:'姓名',x:50,y:40,fontSize:14 }],
      })
      const print = mod('print')
      const built = print.buildBatchHtml(id,tpl.id,[0,count-1],{ forBatches:true })
      const job = print.createJob({ templateId:tpl.id,datasetId:id,recordCount:2,partial:true,historyRows:built.historyRows,
        snapshotHtml:built.snapshotHtml,photoAssets:built.photoAssets })
      const copy = await backup.backup({ dataDir,assetDir,destination,version })
      assert.ok(copy.external)
      fs.writeFileSync(state,JSON.stringify({ hashes,source:copy.path,id,tpl:tpl.id,job:job.id }))
      console.log('SOURCE_OK', { version,photos:count,files:copy.count,ms:Date.now()-start })
    } else if (step === 'restore') {
      const copy = await backup.restore({ source:saved.source,dataDir,destination,version })
      await backup.verifyRestored(copy)
      fs.writeFileSync(state,JSON.stringify({ ...saved,restored:copy.path }))
      console.log('RESTORED_OK',{ version,files:copy.count,ms:Date.now()-start })
    } else {
      const print = mod('print'), { hashes,id,tpl,job } = saved
      const old = fs.readFileSync(print.resolveSnapshot(job),'utf8')
      assert.ok(old.includes(hashes[0]) && old.includes(hashes.at(-1)))
      assert.equal(print.historyScope(job,false).length,2)
      const savePath = path.join(root,'test.pdf')
      const result = await mod('api').call('print:exportPdf',{
        datasetId:id, templateId:tpl,savePath,outputDpi:150,batchRows:25,
      },{ allowWrite:true,printer:mod('printer') })
      assert.equal(result.recordWarning,'')
      assert.equal(result.batches,20)
      assert.equal(mod('pdf-merge').countPdfPagesFromFile(savePath),count)
      const snapshot = print.resolveSnapshot(result.jobId)
      const html = fs.readFileSync(snapshot,'utf8')
      const refs = [...html.matchAll(/src="photos\/([a-f0-9]{64})\.png"/g)].map(m => m[1])
      assert.deepEqual(refs,hashes)
      for (const hash of hashes) assert.equal(digest(fs.readFileSync(path.join(path.dirname(snapshot),'photos',hash+'.png'))),hash)
      assert.deepEqual(print.historyScope(result.jobId,false),mod('dataset').getDataset(id).recordIds)
      console.log('OUTPUT_OK',{ version,pages:result.pages,batches:result.batches,bytes:result.bytes,verifiedPhotos:refs.length,ms:Date.now()-start })
    }
  }
  app.whenReady().then(run).then(() => app.exit(0)).catch(err => { console.error(err); app.exit(1) })
}
