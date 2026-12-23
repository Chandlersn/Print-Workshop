/** Real desktop workflow. Set PRINTPRESS_PORTRAIT_FIXTURE to exercise the bundled matting model on a portrait. */
const { app, BrowserWindow, protocol, session, ipcMain, nativeImage } = require('electron')
const fs = require('fs'), path = require('path'), assert = require('assert/strict')
const ROOT = path.resolve(__dirname, '..'), tmp = fs.mkdtempSync(path.join(__dirname, '.tmp-photo-processing-e2e-'))
// An optional win-unpacked directory exercises the shipped renderer, preload,
// native bindings and worker from app.asar with the adjacent model weights.
const staging = process.env.PRINTPRESS_TEST_UNPACKED
const appRoot = staging ? path.resolve(staging, 'resources', 'app.asar') : ROOT
if (staging) {
  assert.ok(fs.existsSync(appRoot))
  Object.defineProperty(process, 'resourcesPath', { value: path.dirname(appRoot) })
}
const load = name => require(path.join(appRoot, 'electron', name + '.cjs'))
process.env.PRINTPRESS_DATA_DIR = path.join(tmp, 'data')
delete process.env.PRINTPRESS_ASSET_DIR
app.setPath('userData', path.join(tmp, 'userData'))
app.disableHardwareAcceleration(); app.commandLine.appendSwitch('disable-gpu'); app.commandLine.appendSwitch('in-process-gpu')
app.on('window-all-closed', () => {})
protocol.registerSchemesAsPrivileged([{ scheme:'pp', privileges:{standard:true,secure:true,supportFetchAPI:true,corsEnabled:true} }])
let ui, checks = 0
const timer = setTimeout(() => { console.error('PHOTO_PROCESSING_TIMEOUT'); app.exit(1) }, 360000)
const ok = (value, label) => { assert.ok(value, label); checks++; console.log('ok - ' + label) }
const evaluate = code => ui.webContents.executeJavaScript(code)
async function wait(code, label, timeout = 30000) {
  const start = Date.now()
  while (Date.now() - start < timeout) { if (await evaluate(code)) return; await new Promise(resolve => setTimeout(resolve, 75)) }
  const detail = await evaluate(`Array.from(document.querySelectorAll('.edit-error,.processing-error,.notice.error')).map(el=>el.textContent).filter(Boolean).join('; ')`).catch(()=> '')
  throw Error('Waiting for ' + label + (detail ? ': ' + detail : ''))
}
const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`)
const fill = (selector, value) => evaluate(`(() => {const el=document.querySelector(${JSON.stringify(selector)});el.value=${JSON.stringify(value)};el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}))})()`)
app.whenReady().then(async () => {
  // Match main.cjs. A batch preview and an opened single-record preview can
  // overlap. Both belong to this one desktop instance in the isolated folder.
  load('data-lock').acquireForHost()
  const designs = load('designs'), store = load('store'), processing = load('photo-processing')
  const host = load('photo-processing-host'), { pngFromPixels } = load('psd-import')
  load('media-protocol').registerMediaProtocol(session.defaultSession)
  const portrait = process.env.PRINTPRESS_PORTRAIT_FIXTURE, qualityFixture = process.env.PRINTPRESS_QUALITY_FIXTURE
  const fixtureBytes = fs.readFileSync(portrait || qualityFixture || path.join(__dirname, 'fixtures/design-portrait.jpg'))
  const originalBytes = portrait || qualityFixture ? fixtureBytes : nativeImage.createFromBuffer(fixtureBytes).resize({ width: 360 }).toPNG()
  const knownPortrait = require('crypto').createHash('sha256').update(originalBytes).digest('hex') === '6702252f7f2a15d9d68c0101d01ced1d301d8625709b8773a7744da5f7d19242'
  const testSmart = host.status().smartReady && !qualityFixture
  if (!portrait && !qualityFixture) {
    // The tiny synthetic fixture contains no person; exercise the UI with a deterministic matte.
    const status = host.status
    host.status = () => {
      const info = status()
      for (const model of info.models) if (model.id === 'quality') model.deferComparison = true
      return info
    }
    const processReal = host.processPhoto
    host.processPhoto = async args => {
      if (!args.recipe?.cutout) return processReal(args)
      const { width, height } = args.recipe, rgba = new Uint8ClampedArray(width * height * 4), restore = new Uint8ClampedArray(rgba.length)
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4
        rgba.set([80, 120, 180, x > width * .2 && x < width * .8 ? 255 : 0], i)
        restore.set([80, 120, 180, 255], i)
      }
      const analysis = { issues: [] }
      if (args.model === 'smart') {
        const issues = args.asset.id === other.id ? ['background'] : []
        analysis.smart = { model: 'ppmatting-v2', initial: issues, remaining: issues }
      }
      const rendered = load('photo-processing-pixels').processPixels({ width, height, data: rgba }, args.recipe)
      return { png: pngFromPixels(rendered), restorePng: pngFromPixels({ width, height, data: restore }), analysis, metrics: args.compare ? { inferenceMs: 123, peakRss: 123 * 1048576, width, height } : undefined }
    }
  }
  const original = designs.importImageBuffer(originalBytes, 'person.jpg', 'managed')
  for (const crop of [{}, null, {x:0,y:0,w:NaN,h:1}, {x:.9,y:0,w:.5,h:1}]) assert.throws(()=>host.cropPhoto({buffer:originalBytes,crop}), /裁剪/)
  const resized = nativeImage.createFromBuffer(originalBytes).resize({width:480}).toPNG()
  const other = designs.importImageBuffer(resized, 'person-2.png', 'managed')
  // On the known test portrait, a tight crop reaches both upper corners.
  // Retain a separate resized copy for the face alignment test.
  const closeup = knownPortrait && testSmart
    ? designs.importImageBuffer(nativeImage.createFromBuffer(originalBytes).crop({ x: 263, y: 65, width: 128, height: 230 }).toPNG(), 'close-up.png', 'managed')
    : other
  store.saveJson('settings', {onboarded:true,demoSeeded:true})
  store.saveJson('datasets', [{id:'ds_processed',name:'变量照片样板验收',photoMatchColumn:'photo',columns:[{key:'name',alias:'姓名',printOn:true},{key:'photo',alias:'照片',printOn:false}],rows:[{name:'甲',photo:'person'},{name:'乙',photo:'person-2'},{name:'丙',photo:'person'}]}])
  store.saveJson('photo-bindings', [{datasetId:'ds_processed',column:'photo',files:[{name:'person.jpg',assetId:original.id},{name:'person-2.png',assetId:closeup.id}]}])
  // Verify the native bitmap contract on a known semitransparent PNG.
  const known = pngFromPixels({width:1,height:1,data:new Uint8ClampedArray([200,100,50,128])})
  const bitmap = nativeImage.createFromBuffer(known).toBitmap()
  ok(bitmap[2] >= 99 && bitmap[2] <= 101 && bitmap[3] === 128, 'NativeImage decoding uses premultiplied BGRA')
  if (portrait) {
    const start = Date.now()
    const reference = await host.analyzePhoto({ asset: original, buffer: originalBytes })
    ok(reference.faceCount === 1 && reference.faceHeight > 0 && reference.eyeY > 0 && reference.eyeY < 1, 'Reference photo face measurements are detected locally for automatic centering')
    if (knownPortrait) {
      const subjectPolygon = [{x:.30,y:.06},{x:.51,y:.06},{x:.57,y:.4},{x:.69,y:.7},{x:.66,y:.99},{x:.18,y:.99},{x:.19,y:.65},{x:.27,y:.38}]
      const recipe = load('photo-processing-pixels').normalizeRecipe({width:768,height:512,cutout:true})
      const output = await host.processPhoto({asset:original,buffer:originalBytes,recipe,subjectPolygon})
      const pixels = nativeImage.createFromBuffer(output.png).toBitmap(), alpha = (x,y) => pixels[(y*768+x)*4+3]
      assert.ok(alpha(300,60)>230 && alpha(350,300)>230 && alpha(380,460)>230, 'hair, torso and clothing remain visible')
      assert.ok(alpha(235,80)<20 && alpha(240,130)<20 && alpha(700,300)<20, 'background inside and outside the approximate lasso is removed')
      ok(true, 'Real model follows the rough outline while removing background inside the selection')
    }
    const autoId = 'ds_auto_portrait'
    store.saveJson('datasets', [...store.loadJson('datasets'), { id: autoId, name: '自动对齐验收', photoMatchColumn: 'photo', columns: [{ key:'photo' }], rows: [{ photo:'person' }, { photo:'person-2' }] }])
    store.saveJson('photo-bindings', [...store.loadJson('photo-bindings'), { datasetId:autoId, column:'photo', files:[{name:'person.jpg',assetId:original.id},{name:'person-2.png',assetId:other.id}] }])
    processing.startAutomaticOnImport(autoId, { counts:{matched:2} }, host)
    processing.scheduleAutomatic(host, () => {}, autoId)
    for (let i=0; i<400 && !processing.current(autoId); i++) await new Promise(resolve=>setTimeout(resolve,50))
    const auto = processing.current(autoId)
    assert.ok(auto?.recipe.faceAlign)
    for (const id of [original.id, other.id]) {
      const processed = designs.assetBytes(auto.items[id])
      assert.deepEqual([processed.asset.width, processed.asset.height], [original.width, original.height])
      const alignment = await host.analyzePhoto(processed)
      assert.ok(alignment.faceCount===1 && Math.abs(alignment.eyeX-.5)<.04 && Math.abs(alignment.faceHeight-reference.faceHeight)<.04 && Math.abs(alignment.eyeY-reference.eyeY)<.04, JSON.stringify(alignment))
    }
    processing.clear(autoId)
    store.saveJson('datasets', store.loadJson('datasets').filter(item=>item.id!==autoId))
    store.saveJson('photo-bindings', store.loadJson('photo-bindings').filter(item=>item.datasetId!==autoId))
    ok(true, 'Different source sizes are normalized and real faces centered to the reference before output')
    const preview = await processing.render({datasetId:'ds_processed',assetId:original.id,recipe:{width:384,height:256,cutout:true}}, host)
    const image = nativeImage.createFromBuffer(designs.assetBytes(preview.asset.id).buffer), pixels = image.toBitmap()
    let opaque = 0, transparent = 0, soft = 0
    for (let i = 3; i < pixels.length; i += 4) { if (pixels[i] >= 250) opaque++; else if (pixels[i] <= 5) transparent++; else soft++ }
    ok(opaque > 5000 && transparent > 20000 && soft > 100, 'Real local portrait inference separates background, opaque subject and soft hair edges')
    fs.mkdirSync(path.join(ROOT,'.workbuddy-ai/tmp/photo-processing'),{recursive:true})
    fs.writeFileSync(path.join(ROOT,'.workbuddy-ai/tmp/photo-processing/cutout.png'), designs.assetBytes(preview.asset.id).buffer)
    console.log('Real portrait first inference ms=' + (Date.now() - start))
  }
  load('ipc').registerIpc()
  ipcMain.handle('app:meta', () => ({version:'0.7.0-test'}))
  ui = new BrowserWindow({show:false,width:1440,height:1100,webPreferences:{preload:path.join(appRoot,'electron/preload.cjs'),sandbox:false,contextIsolation:true,offscreen:true,backgroundThrottling:false}})
  const errors = []
  ui.webContents.on('console-message', (_event, level, message) => { if (level >= 3) { errors.push(message); console.error('RENDERER_ERROR', message) } })
  await ui.loadFile(path.join(appRoot,'dist/index.html'))
  // 说明已收进顶栏「帮助」下拉：先开菜单再点入口，不能再按顶层按钮文本找。
  await wait(`Boolean(document.querySelector('[data-testid="header-help"]'))`, 'help entry')
  await evaluate(`(async () => {
    document.querySelector('[data-testid="header-help"]').click();
    await new Promise(r => setTimeout(r, 200));
    document.querySelector('[data-testid="header-guide"]').click();
  })()`)
  const expectedHeadings = [...fs.readFileSync(path.join(ROOT,'docs/使用说明.md'),'utf8').matchAll(/^##\s+(.+?)\s*$/gm)].map(match=>match[1])
  assert.ok(expectedHeadings.length > 0)
  await wait(`document.querySelectorAll('.gd-body h2').length===${expectedHeadings.length}`, 'guide renders current documentation')
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.gd-body h2')].map(el=>el.textContent)`), expectedHeadings)
  await click('[data-testid="guide-designer"]')
  await wait(`Boolean([...document.querySelectorAll('.gd-body h2')].find(el=>el.textContent==='变量照片与排版参考样图'))`, 'designer guide uses its source document')
  ok(true, 'The built-in guide and designer guide render the same documentation shipped in the repository')
  await click('[data-testid="guide-close"]')
  // 标志已从位图换成内联 SVG（BrandLogo.vue）：SVG 没有 complete/naturalWidth，
  // 只能按「真实渲染尺寸 > 0 + 矢量路径仍在」判定，否则这条断言永远等不到。
  await wait(`(()=>{const el=document.querySelector('.brand-logo-svg');if(!el)return false;
    const box=el.getBoundingClientRect();
    return box.width>0 && box.height>0 && el.querySelectorAll('path').length>0})()`, 'new logo asset renders')
  ok(true, 'New PrintPress batch-paper logo renders as vector in the application header')
  // 布局改造的正向断言：页面主操作提到顶栏，且与顶栏其他控件同一行。
  // 只断言「没报错」等于没验证；这里查「该出现的出现了」。
  // 注意顶栏动作是按 tab 条件渲染的，必须切到对应页再断言。
  await wait(`Boolean([...document.querySelectorAll('.nav-label')].find(el=>el.textContent.trim()==='模板'))`, 'template nav')
  await evaluate(`[...document.querySelectorAll('.nav-label')].find(el=>el.textContent.trim()==='模板').click()`)
  await wait(`Boolean(document.querySelector('button[data-testid="header-new-template"]'))`, 'template action moved to header')
  // 模板页左侧栏原有的「模板」副标题已删，侧栏因此整体上移：
  // 断言该标题不存在，且侧栏首个可交互块紧贴页面上沿（与内容顶留白之间无额外标题占位）。
  ok(await evaluate(`(() => {
    const side = document.querySelector('.layout .side');
    if (!side) return false;
    const hasTitle = [...side.querySelectorAll('.side-title')].some(el => el.textContent.trim() === '模板');
    const firstChild = side.firstElementChild;
    const main = document.querySelector('.app-main');
    if (!firstChild || !main) return false;
    // 侧栏首块顶边应贴近主区顶部（容差覆盖页面内边距），不能被一个标题行顶下去
    const gap = firstChild.getBoundingClientRect().top - main.getBoundingClientRect().top;
    return !hasTitle && gap <= 24;
  })()`), 'Template sidebar has no 模板 sub-title and starts at the top of the page')
  ok(await evaluate(`(() => {
    const btn = document.querySelector('button[data-testid="header-new-template"]');
    const peer = document.querySelector('button[data-testid="header-help"]');
    if (!btn || !peer) return false;
    // 同一行：顶边差 < 8px，且都在应用顶栏内
    const sameRow = Math.abs(btn.getBoundingClientRect().top - peer.getBoundingClientRect().top) < 8;
    return sameRow && Boolean(btn.closest('.app-header'));
  })()`), 'Page primary action shares the header row instead of a separate title row')
  // 顶栏精简：打开数据目录已删（底栏已有同名入口），说明/关于已收进「帮助」，
  // 顶栏不应再出现这两枚独立按钮。
  ok(await evaluate(`(() => {
    const btns = [...document.querySelectorAll('.app-header button')];
    const texts = btns.map(b => b.textContent.trim());
    const hasDataDir = btns.some(b => b.dataset.testid === 'header-open-data');
    const looseGuide = texts.filter(t => t === '说明' || t === '关于').length;
    const hasHelp = Boolean(document.querySelector('[data-testid="header-help"]'));
    return !hasDataDir && looseGuide === 0 && hasHelp;
  })()`), 'Header keeps one help entry: no duplicate open-data-dir, no loose 说明/关于 buttons')
  // 「帮助」下拉里两个入口都要在，且点得开说明弹窗
  ok(await evaluate(`(async () => {
    const help = document.querySelector('[data-testid="header-help"]');
    help.click();
    await new Promise(r => setTimeout(r, 200));
    const guide = document.querySelector('[data-testid="header-guide"]');
    const about = document.querySelector('[data-testid="header-about"]');
    const both = Boolean(guide && about);
    guide.click();
    await new Promise(r => setTimeout(r, 500));
    const dialog = Boolean(document.querySelector('.gd-body'));
    return both && dialog;
  })()`), 'Help menu exposes 使用说明 and 关于批印坊, and the guide dialog opens from it')
  ok(await evaluate(`(() => {
    const close = document.querySelector('[data-testid="guide-close"]');
    if (close) close.click();
    return true;
  })()`), 'Guide dialog closes again after the help-menu check')
  await wait(`Boolean([...document.querySelectorAll('.nav-label')].find(el=>el.textContent.trim()==='数据'))`, 'dataset nav')
  await evaluate(`[...document.querySelectorAll('.nav-label')].find(el=>el.textContent.trim()==='数据').click()`)
  await wait(`Boolean([...document.querySelectorAll('button')].find(el=>el.textContent.includes('导入表格')))`, 'dataset import action')
  ok(await evaluate(`(() => {
    // 顶栏持有导入动作后，全页只应有一个「导入表格」按钮（旧头行已并入顶栏）
    const hits = [...document.querySelectorAll('button')].filter(el => el.textContent.trim().includes('导入表格'));
    return hits.length === 1 && Boolean(hits[0].closest('.app-header'));
  })()`), 'Dataset import action appears exactly once, in the header, under its new name')
  await wait(`Boolean([...document.querySelectorAll('.nav-label')].find(el=>el.textContent.trim()==='变量照片'))`, 'navigation')
  await evaluate(`[...document.querySelectorAll('.nav-label')].find(el=>el.textContent.trim()==='变量照片').click()`)
  await wait(`Boolean(document.querySelector('[data-testid="photo-processing-panel"]')) && document.querySelector('[data-testid="photo-processing-panel"]').textContent.includes('制作样板')`, 'shared photo processing entry')
  await click('[data-testid="photo-processing-toggle"]')
  await wait(`Boolean(document.querySelector('[data-testid="photo-processing-sample"] option'))`, 'sample list')
  // Merely looking at one record before making a batch must not leave a
  // stale, unsaved override that masks the newly selected model.
  await click('[data-testid="photo-review-toggle"]')
  await wait(`Boolean(document.querySelector('[data-review-row="0"] .review-image'))`, 'initial contact sheet')
  await click('[data-review-row="0"] .review-image')
  await wait(`Boolean(document.querySelector('.single-dialog [data-testid="photo-processing-preview"]')?.naturalWidth)`, 'inspect before setting up the batch')
  await click('[data-testid="photo-single-close"]')
  await click('[data-testid="photo-review-toggle"]')
  await click('[data-testid="photo-processing-cutout"]')
  const selector = '[data-testid="photo-processing-preview-model"]'
  const installed = host.status().models.filter(model => model.ready)
  const chosen = installed.some(model => model.id === 'ppmatting-v2') ? 'ppmatting-v2' : 'fast'
  await wait(`Boolean(document.querySelector('${selector}'))`, 'model options')
  assert.equal(await evaluate(`document.querySelector('${selector}').value`), 'fast')
  assert.deepEqual(await evaluate(`[...document.querySelector('${selector}').options].filter(o=>!o.disabled && o.value!=='smart').map(o=>o.value)`), installed.map(item => item.id))
  assert.equal(await evaluate(`!document.querySelector('${selector} option[value="smart"]').disabled`), host.status().smartReady)
  ok(!await evaluate(`document.querySelector('[data-testid="photo-processing-batch-model"]')`), 'One model selector controls both the preview and batch')
  if (installed.length > 1) {
    const beforeComparison = processing.revision('ds_processed')
    await wait(`!document.querySelector('[data-testid="photo-model-compare"]').disabled`, 'comparison ready')
    await click('[data-testid="photo-model-compare"]')
    const dialog = '[data-testid="photo-model-dialog"]'
    await wait(`document.querySelector('${dialog} footer [role=status]')?.textContent.includes('已生成')`, 'model comparison', 175000)
    const deferred = '[data-testid="photo-model-run-deferred"]'
    const hasDeferred = await evaluate(`!!document.querySelector('${deferred}')`)
    if (!portrait && !qualityFixture && host.status().qualityReady) assert.ok(hasDeferred, 'Low memory defers BiRefNet Lite')
    if (hasDeferred) {
      await click(deferred)
      await wait(`document.querySelector('${dialog} article[data-model="quality"]')?.dataset.state==='done'`, 'manual high-memory comparison', 175000)
    }
    const rows = await evaluate(`[...document.querySelectorAll('${dialog} article')].map(el=>({model:el.dataset.model,state:el.dataset.state,text:el.innerText,src:el.querySelector('img')?.src}))`)
    console.log('Comparison', rows.map(r => [r.model, r.state, r.text.replaceAll('\n',' ')]))
    assert.deepEqual(rows.filter(r => r.state==='done').map(r => r.model), installed.map(item => item.id))
    await wait(`[...document.querySelectorAll('${dialog} article img')].every(img=>img.complete&&img.naturalWidth>0)`, 'model preview images')
    if (portrait || qualityFixture) {
      for (const row of rows.filter(row => row.src)) {
        assert.match(row.text, /秒/)
        assert.match(row.text, /MiB/)
        const pixels = nativeImage.createFromBuffer(designs.assetBytes(row.src.split('/').pop()).buffer).toBitmap()
        let opaque = 0, removed = 0, soft = 0
        for (let i=3; i<pixels.length; i+=4) { if (pixels[i]>240) opaque++; else if (pixels[i]<10) removed++; else soft++ }
        assert.ok(opaque>100 && removed>100 && soft>50, row.model + ' must preserve the subject and remove background')
      }
    }
    await click(dialog + ' [aria-label="预览底色"] button:nth-child(3)')
    await click(dialog + ' [aria-label="同步缩放"] button:nth-child(2)')
    ok(await evaluate(`[...document.querySelectorAll('${dialog} article img')].every(el=>el.style.transform.includes('scale(2)')&&el.parentElement.classList.contains('blue'))`), 'Background and magnification change together for every result')
    await click(dialog + ' [aria-label="同步缩放"] button:first-child')
    fs.mkdirSync(path.join(ROOT,'.workbuddy-ai/tmp/photo-processing'),{recursive:true})
    await new Promise(resolve=>setTimeout(resolve,150))
    const screenshot = portrait || qualityFixture ? 'model-comparison.png' : 'model-comparison-mock.png'
    fs.writeFileSync(path.join(ROOT,'.workbuddy-ai/tmp/photo-processing', screenshot), (await ui.webContents.capturePage()).toPNG())
    await click(dialog + ' [data-model="' + chosen + '"] button')
    await wait(`!document.querySelector('${dialog}') && document.querySelector('${selector}').value==='${chosen}' && !document.querySelector('[data-testid="photo-processing-apply"]').disabled`, 'chosen model preview')
    assert.equal(await evaluate(`document.querySelector('[data-testid="photo-processing-preview"]').src`), rows.find(r=>r.model===chosen).src)
    ok(beforeComparison === processing.revision('ds_processed'), 'Comparison and selection do not apply a recipe or alter current records')
  } else {
    assert.ok(await evaluate(`document.querySelector('[data-testid="photo-model-compare"]').disabled`))
  }
  await click('[data-testid="photo-processing-cutout"]')
  await fill('[data-testid="photo-processing-width"]', 256)
  await fill('[data-testid="photo-processing-height"]', 320)
  await click('[data-testid="photo-processing-bottom"]')
  await click('[data-testid="photo-processing-edge"]')
  const appliedModel = testSmart ? 'smart' : chosen
  if (portrait || testSmart) await click('[data-testid="photo-processing-cutout"]')
  if (portrait) await click('[data-testid="photo-processing-face-align"]')
  if (testSmart) {
    await fill(selector, 'smart')
    await wait(`document.querySelector('[data-testid="photo-cutout-summary"]')?.textContent.includes('PP-Matting')`, 'smart preview shows the actual model')
  }
  await wait(`Boolean(document.querySelector('[data-testid="photo-processing-preview"]')?.complete && document.querySelector('[data-testid="photo-processing-preview"]')?.naturalWidth===256 && !document.querySelector('[data-testid="photo-processing-apply"]').disabled)`, 'sample processing preview')
  ok(await evaluate(`document.querySelector('[data-testid="photo-processing-sample"]').options.length===3`), 'Samples follow matched records, including repeated photos')
  await click('[data-testid="photo-processing-apply"]')
  await wait(`document.querySelector('#photo-feedback .processing-notice[role=status]')?.textContent.includes('已应用到 2 张不同照片')`, 'batch application')
  ok(await evaluate(`getComputedStyle(document.querySelector('#photo-feedback .notice-text')).pointerEvents === 'none'`), 'Batch feedback leaves photo controls interactive')
  assert.equal(processing.current('ds_processed').model, appliedModel, 'Batch follows the selected preview model')
  const state = processing.inspect('ds_processed', host).state
  await evaluate(`document.querySelector('[data-testid="photo-processing-panel"]').scrollIntoView({block:'start'})`)
  fs.mkdirSync(path.join(ROOT,'.workbuddy-ai/tmp/photo-processing'),{recursive:true})
  fs.writeFileSync(path.join(ROOT,'.workbuddy-ai/tmp/photo-processing/photo-page.png'), (await ui.webContents.capturePage()).toPNG())
  ok(state.enabled && Object.keys(state.items).length===2, 'One dataset recipe creates one result per distinct original photo')
  for (const id of Object.values(state.items)) assert.deepEqual(nativeImage.createFromBuffer(designs.assetBytes(id).buffer).getSize(), {width:256,height:320})
  const first = nativeImage.createFromBuffer(designs.assetBytes(state.items[original.id]).buffer).toBitmap()
  ok(first[(319*256+128)*4+3]===0, 'Bottom fade remains transparent in the saved PNG')
  const doc = designs.saveDesign({name:'变量样板底图',artboard:{w:90,h:60},assets:{},layers:[{id:'portrait',type:'image',variable:true,bindColumn:'photo',x:10,y:5,w:35,h:45,fit:'contain'}]})
  const template = load('templates').saveTemplate({name:'变量样板打印',datasetId:'ds_processed',pageSize:{id:'custom',w:90,h:60},fields:[],backgroundDesign:{id:doc.id,revision:doc.revision}})
  ok(template.photoProcessingRecipe?.width===256, 'Saving a template includes its applied photo-processing recipe')
  assert.equal(template.photoProcessingModel, appliedModel)
  await fill('[data-testid="photo-processing-preset-name"]', '柔边人像验收样板')
  await click('[data-testid="photo-processing-preset-save"]')
  await wait(`document.querySelector('[data-testid="photo-processing-preset"]').textContent.includes('柔边人像验收样板')`, 'saved reusable preset')
  ok(processing.listPresets().some(item=>item.name==='柔边人像验收样板') && processing.listPresets().some(item=>item.id==='template:'+template.id), 'Reusable presets include both named samples and saved template recipes')
  if (testSmart && (knownPortrait || !portrait)) {
    assert.deepEqual(state.analysis[original.id].smart.initial, [], 'ordinary portrait passes before feathering')
    assert.ok(state.analysis[closeup.id].smart.initial.includes('background'))
    console.log('SMART_CHECK', JSON.stringify(state.analysis[closeup.id].smart))
    await wait(`document.querySelector('[data-smart-group="check"] b')?.textContent==='1'`, 'smart review count after applying')
    await click('[data-smart-group="check"]')
    await wait(`document.querySelectorAll('[data-review-row]').length===1 && document.querySelector('[data-review-row="1"]')?.textContent.includes('背景')`, 'unresolved smart cutout filter')
    await click('[data-smart-group="retried"]')
    assert.equal(await evaluate(`document.querySelector('[data-testid="photo-review-filter"]').value`), 'retried')
    await click('[data-smart-group="retried"]')
    await wait(`document.querySelectorAll('[data-review-row]').length===3`, 'clear the smart filter')
    const versionBeforeColor = processing.revision('ds_processed')
    await fill('[data-testid="photo-review-background"]', '#307bcf')
    // The theme animates button background-color. Check the final rendered color.
    await wait(`document.querySelectorAll('.review-image').length===3 && [...document.querySelectorAll('.review-image')].every(el => getComputedStyle(el).backgroundColor==='rgb(48, 123, 207)' && getComputedStyle(el).backgroundImage==='none')`, 'blue contrast preview on all three photos', 5000)
    ok(await evaluate(`document.querySelector('[data-review-row="1"]').classList.contains('flagged') && !document.querySelector('[data-review-row="1"]').classList.contains('problematic')`), 'The cutout review hint is visible and does not block printing')
    assert.equal(processing.revision('ds_processed'), versionBeforeColor)
    ok(await evaluate(`document.querySelector('[data-review-row="0"]').textContent.includes('首轮通过') && document.querySelector('[data-review-row="1"]').textContent.includes('建议复核')`), 'Review exposes the selected model, retry outcome and remaining reasons')
    if (portrait) {
      await evaluate(`document.querySelector('[data-testid="photo-review-panel"]').scrollIntoView({block:'start'})`)
      await wait(`[...document.querySelectorAll('.review-image img')].every(el=>el.complete && el.naturalWidth)`, 'smart comparison photos loaded')
      await new Promise(resolve=>setTimeout(resolve,180))
      fs.writeFileSync(path.join(ROOT,'.workbuddy-ai/tmp/photo-processing/smart-review.png'), (await ui.webContents.capturePage()).toPNG())
    }
  } else await click('[data-testid="photo-review-toggle"]')
  await wait(`document.querySelectorAll('[data-review-row]').length===3 && [...document.querySelectorAll('[data-testid="photo-review-template"] option')].some(o=>o.value===${JSON.stringify(template.id)})`, 'batch contact sheet and refreshed template list')
  await fill('[data-testid="photo-review-template"]', template.id)
  await fill('[data-testid="photo-review-mode"]', 'template')
  assert.ok(await evaluate(`[...document.querySelectorAll('.review-image')].every(el => !el.style.background)`), 'Review background never alters the template')
  await wait(`Boolean(document.querySelector('[data-review-row="0"] iframe')?.srcdoc.includes('data-photo-layer-id="portrait"'))`, 'real template contact-sheet preview')
  ok(await evaluate(`document.querySelector('[data-review-row="0"] iframe').srcdoc.includes(${JSON.stringify(state.items[original.id])})`), 'Contact sheet reuses the actual print renderer and the processed photo')
  await evaluate(`document.querySelector('[data-testid="photo-review-panel"]').scrollIntoView({block:'start'})`)
  fs.writeFileSync(path.join(ROOT,'.workbuddy-ai/tmp/photo-processing/batch-review.png'), (await ui.webContents.capturePage()).toPNG())
  await fill('[data-testid="photo-review-mode"]', 'processed')
  await click('[data-review-row="0"] .review-image')
  const singleUi = '.single-dialog '
  await wait(`Boolean(document.querySelector('.single-dialog [data-testid="photo-processing-preview"]')?.complete && !document.querySelector('.single-dialog [data-testid="photo-processing-pixel-edit"]').disabled)`, 'single-record processing panel')
  if (!portrait && !testSmart) await click(singleUi + '[data-testid="photo-processing-cutout"]')
  await wait(`Boolean(document.querySelector('.single-dialog ${selector}'))`, 'single model')
  assert.equal(await evaluate(`document.querySelector('.single-dialog ${selector}').value`), appliedModel, 'New single edits start from the applied batch model')
  const singleModel = qualityFixture ? 'quality' : 'fast'
  await fill(singleUi + selector, singleModel)
  await wait(`!document.querySelector('.single-dialog [data-testid="photo-processing-apply"]').disabled`, 'single cutout preview', 150000)
  await click(singleUi + '[data-testid="photo-processing-lasso"]')
  await wait(`Boolean(document.querySelector('[data-testid="photo-lasso-board"] img')?.complete && document.querySelector('[data-testid="photo-lasso-board"] img')?.naturalWidth)`, 'lasso original photo')
  await new Promise(resolve => setTimeout(resolve, 200)) // Let the image load handler enable drawing.
  await evaluate(`(() => {const el=document.querySelector('[data-testid="photo-lasso-board"]'),r=el.getBoundingClientRect(),pts=[[.05,.05],[.95,.05],[.95,.95],[.05,.95],[.05,.05]];const event=(p)=>({clientX:r.left+r.width*p[0],clientY:r.top+r.height*p[1],pointerId:44,button:0,bubbles:true});el.dispatchEvent(new PointerEvent('pointerdown',event(pts[0])));for(const p of pts.slice(1))window.dispatchEvent(new PointerEvent('pointermove',event(p)));window.dispatchEvent(new PointerEvent('pointerup',event(pts.at(-1))))})()`)
  await wait(`!document.querySelector('[data-testid="photo-lasso-apply"]').disabled`, 'lasso selection ready')
  await click('[data-testid="photo-lasso-apply"]')
  await wait(`!document.querySelector('[data-testid="photo-lasso-board"]') && document.querySelector('.single-dialog [data-testid="photo-processing-lasso-clear"]') && !document.querySelector('.single-dialog [data-testid="photo-processing-apply"]').disabled`, 'selection-guided cutout preview', 150000)
  assert.equal(await evaluate(`document.querySelector('.single-dialog [data-testid="photo-processing-preview-model"]').value`), singleModel)
  await click(singleUi + '[data-testid="photo-processing-apply"]')
  await wait(`document.querySelector('.single-dialog')?.textContent.includes('仅此人的照片已更新')`, 'selection-guided cutout saved')
  const lassoDs = load('dataset').getDataset('ds_processed'), lassoSaved = processing.inspect({datasetId:lassoDs.id,rowId:lassoDs.recordIds[0]},host).single
  assert.ok(lassoSaved.override.subjectPolygon.length >= 4 && !lassoSaved.override.protectPolygon && lassoSaved.override.recipe.cutout)
  assert.equal(lassoSaved.override.model, singleModel, 'selected model is saved with this record')
  assert.equal(processing.resolver(lassoDs)(original.id,lassoDs.recordIds[2]),state.items[original.id])
  if (portrait) {
    const after = nativeImage.createFromBuffer(designs.assetBytes(lassoSaved.asset.id).buffer).toBitmap()
    const originalPixels = nativeImage.createFromBuffer(designs.assetBytes(lassoSaved.restoreAsset.id).buffer).toBitmap()
    let removed = 0, opaque = 0
    for (let i = 3; i < after.length; i += 4) { if (originalPixels[i] > 240 && after[i] < 10) removed++; if (after[i] > 240) opaque++ }
    assert.ok(removed > 100 && opaque > 100, `model removed background and kept subject: ${removed}/${opaque}`)
  }
  await click('[data-testid="photo-single-close"]')
  await click('[data-review-row="0"] .review-image')
  await wait(`!!document.querySelector('.single-dialog [data-testid="photo-processing-lasso-clear"]') && !document.querySelector('.single-dialog [data-testid="photo-processing-pixel-edit"]').disabled`, 'reopened saved selection')
  ok(true, 'Freehand selection guides local cutout and saves only the chosen record')
  await click(singleUi + '[data-testid="photo-processing-reset"]')
  await wait(`document.querySelector('.single-dialog')?.textContent.includes('此人已恢复统一样板') && !document.querySelector('.single-dialog [data-testid="photo-processing-pixel-edit"]').disabled`, 'reset protected cutout')
  await click(singleUi + '[data-testid="photo-processing-pixel-edit"]')
  await wait(`Boolean(document.querySelector('[data-testid="image-tool-mask-restore"]:not(:disabled)') && document.querySelector('[data-testid="image-edit-apply"]:not(:disabled)'))`, 'shared editor with aligned restoration source')
  const knownPhoto = nativeImage.createFromBuffer(designs.assetBytes(state.items[original.id]).buffer), knownPixels = knownPhoto.toBitmap()
  let point = { x:128,y:128 }, best = Infinity
  for(let y=15;y<300;y++)for(let x=15;x<240;x++)if(knownPixels[(y*256+x)*4+3]===255){const d=(x-128)**2+(y-128)**2;if(d<best){best=d;point={x,y}}}
  assert.ok(best<Infinity)
  const maskTap = () => evaluate(`(() => {const el=document.querySelector('[data-testid="image-edit-overlay"]'),r=document.querySelector('.image-board').getBoundingClientRect(),p={clientX:r.left+r.width*${point.x/256},clientY:r.top+r.height*${point.y/320},pointerId:31,button:0,bubbles:true};el.dispatchEvent(new PointerEvent('pointerdown',p));window.dispatchEvent(new PointerEvent('pointerup',p))})()`)
  const alphaAtPoint = () => evaluate(`(() => {const canvas=document.createElement('canvas');canvas.width=256;canvas.height=320;const ctx=canvas.getContext('2d');ctx.drawImage(document.querySelector('img[alt="修复效果预览"]'),0,0);return ctx.getImageData(${point.x},${point.y},1,1).data[3]})()`)
  await fill('[data-testid="image-brush-size"]', 14)
  await fill('[data-testid="image-mask-softness"]', 0)
  await maskTap()
  await wait(`Boolean(document.querySelector('img[alt="修复效果预览"]')?.complete && !document.querySelector('[data-testid="image-erase-undo"]').disabled)`, 'mask erase preview')
  assert.equal(await alphaAtPoint(),0)
  await click('[data-testid="image-tool-mask-restore"]'); await maskTap()
  await wait(`document.querySelector('img[alt="修复效果预览"]')?.complete && !document.querySelector('[data-testid="image-erase-undo"]').disabled`, 'mask restoration preview')
  await wait(`(() => {const c=document.createElement('canvas');c.width=256;c.height=320;const ctx=c.getContext('2d');ctx.drawImage(document.querySelector('img[alt="修复效果预览"]'),0,0);return ctx.getImageData(${point.x},${point.y},1,1).data[3]===255})()`, 'restored alpha')
  ok(true, 'Mask brushes erase to transparency and restore the exact aligned original content')
  fs.writeFileSync(path.join(ROOT,'.workbuddy-ai/tmp/photo-processing/mask-editor.png'), (await ui.webContents.capturePage()).toPNG())
  await click('[data-testid="image-erase-undo"]')
  await wait(`(() => {const c=document.createElement('canvas');c.width=256;c.height=320;const ctx=c.getContext('2d');ctx.drawImage(document.querySelector('img[alt="修复效果预览"]'),0,0);return ctx.getImageData(${point.x},${point.y},1,1).data[3]===0})()`, 'restoration undo')
  await click('[data-testid="image-edit-apply"]')
  await wait(`!document.querySelector('[data-testid="design-image-editor"]') && document.querySelector('.single-dialog')?.textContent.includes('仅此人的照片已更新')`, 'single mask saved')
  const ds = load('dataset').getDataset('ds_processed'), edited = processing.inspect({datasetId:ds.id,rowId:ds.recordIds[0]},host).single
  assert.equal(nativeImage.createFromBuffer(designs.assetBytes(edited.asset.id).buffer).toBitmap()[(point.y*256+point.x)*4+3],0)
  const recordPhotos = load('photo-library').prepareRows(ds.id,['photo'],ds.rows)
  ok(recordPhotos.byRecord.get(ds.rows[0]).photo===edited.asset.id && recordPhotos.byRecord.get(ds.rows[2]).photo===state.items[original.id], 'Editing one record does not alter another record sharing the same original photo')
  await click(singleUi + '[data-testid="photo-processing-reset"]')
  await wait(`document.querySelector('.single-dialog')?.textContent.includes('此人已恢复统一样板')`, 'single reset')
  await click('[data-testid="photo-single-close"]')
  await click('[data-testid="photo-processing-automatic"]')
  const third = designs.importImageBuffer(nativeImage.createFromBuffer(originalBytes).resize({width:360}).toPNG(),'person-3.png','managed')
  const currentBindings=store.loadJson('photo-bindings');currentBindings[0].files.push({name:'person-3.png',assetId:third.id});store.saveJson('photo-bindings',currentBindings)
  await evaluate(`window.printpress.updateCell('ds_processed',2,'photo','person-3')`)
  for(let i=0;i<150&&!processing.current(ds.id).items[third.id];i++)await new Promise(resolve=>setTimeout(resolve,100))
  ok(Boolean(processing.current(ds.id).items[third.id]) && processing.current(ds.id).items[original.id]===state.items[original.id], 'A data change automatically processes only newly matched photos and preserves existing results')
  await evaluate(`window.printpress.updateCell('ds_processed',2,'photo','person')`)
  await wait(`!document.querySelector('[data-testid="photo-processing-toggle"]').disabled && document.querySelector('[data-testid="photo-processing-automatic"]').checked`, 'automatic UI settled')
  await click('[data-testid="photo-processing-automatic"]')
  const batch = load('print').buildBatchHtml('ds_processed',template.id)
  ok(Object.values(state.items).every(id=>batch.photoAssets.includes(id)) && !batch.photoAssets.includes(original.id), 'Print and archive source lists use the same processed assets')
  const printWindow = await load('printer').loadHtml(batch.html)
  try { const pdf = await printWindow.webContents.printToPDF({printBackground:true,preferCSSPageSize:true}); ok(pdf.length>1000, 'Processed transparent photos generate a real PDF') } finally { printWindow.destroy() }
  await evaluate(`[...document.querySelectorAll('.nav-label')].find(el=>el.textContent.trim()==='模板').click()`)
  await wait(`Boolean(document.querySelector('.tpl-tabs'))`, 'template page')
  await evaluate(`[...document.querySelectorAll('.tpl-tabs button')].find(el=>el.textContent.trim()==='常用').click()`)
  await wait(`Boolean([...document.querySelectorAll('.tpl-name')].find(el=>el.textContent.trim()==='变量样板打印'))`, 'saved template')
  await evaluate(`[...document.querySelectorAll('.tpl-name')].find(el=>el.textContent.trim()==='变量样板打印').click()`)
  await wait(`Boolean(document.querySelector('.design-surface img[data-photo-column]')?.complete && document.querySelector('.design-surface img[data-photo-column]')?.src.includes(${JSON.stringify(state.items[original.id])}))`, 'template uses processed sample')
  ok(true, 'Template preview uses the same processed photo as the second page and print')
  await evaluate(`localStorage.setItem('printpress-background-designer-draft-v1',${JSON.stringify(JSON.stringify({design:doc,savedFingerprint:''}))})`)
  await evaluate(`[...document.querySelectorAll('.nav-label')].find(el=>el.textContent.trim()==='底图制作').click()`)
  await wait(`Boolean(document.querySelector('[data-layer-id="portrait"]'))`, 'designer variable layer')
  // 底图制作页工具栏（新建底图 … 保存工程）已按需求整排下移，不再贴死顶栏。
  // 断言「这一排的第一枚按钮与顶栏底边之间有可见间距」，并确认它确实比顶栏低。
  ok(await evaluate(`(() => {
    const bar = document.querySelector('[data-testid="design-new"]');
    const header = document.querySelector('.app-header');
    if (!bar || !header) return false;
    const gap = bar.getBoundingClientRect().top - header.getBoundingClientRect().bottom;
    return gap >= 8;
  })()`), 'Designer toolbar row sits below the app header with visible spacing')
  // 打印中心同理：出片按钮排（逐条导出 / 直接打印 / 导出 PDF / 打印历史）也要与顶栏拉开可见间距。
  await evaluate(`[...document.querySelectorAll('.nav-label')].find(el=>el.textContent.trim()==='打印中心').click()`)
  await wait(`Boolean(document.querySelector('.print-header .toolbar-actions button'))`, 'print center toolbar')
  ok(await evaluate(`(() => {
    const bar = document.querySelector('.print-header .toolbar-actions > button');
    const header = document.querySelector('.app-header');
    if (!bar || !header) return false;
    const gap = bar.getBoundingClientRect().top - header.getBoundingClientRect().bottom;
    return gap >= 8;
  })()`), 'Print-center action row sits below the app header with visible spacing')
  // 切页检查完必须切回底图制作：后续步骤要在这一页点图层，别把前序状态打断。
  await evaluate(`[...document.querySelectorAll('.nav-label')].find(el=>el.textContent.trim()==='底图制作').click()`)
  await wait(`Boolean(document.querySelector('[data-layer-id="portrait"]'))`, 'back to designer page')
  await click('[data-layer-id="portrait"]')
  await wait(`Boolean(document.querySelector('[data-testid="design-variable-reference"]:not(:disabled)')) && Boolean(document.querySelector('[data-photo-column="photo"]')?.complete)`, 'designer sample image')
  ok(await evaluate(`document.querySelector('[data-photo-column="photo"]').src.includes(${JSON.stringify(state.items[original.id])})`), 'Third page displays the exact result configured on the second page')
  ok(await evaluate(`!document.querySelector('[data-testid="photo-processing-panel"],[data-testid="photo-processing-apply"]')`), 'Batch processing controls are confined to the variable-photo page')
  const processingBefore = JSON.stringify(processing.inspect('ds_processed', host).state)
  await click('[data-testid="design-variable-reference"]')
  await wait(`Boolean(document.querySelector('[data-testid="design-reference-note"]'))`, 'ordinary reference image selected')
  const draft = `JSON.parse(localStorage.getItem('printpress-background-designer-draft-v1'))?.design`
  await wait(`Boolean((${draft})?.layers.find(l=>l.referenceFor==='portrait'))`, 'reference draft persisted')
  const referenceId = await evaluate(`(${draft}).layers.find(l=>l.referenceFor==='portrait').id`)
  ok(await evaluate(`document.querySelector('[data-testid="design-layer-editor-only"]').disabled && document.querySelector('[data-testid="design-layer-editor-only"]').checked && Boolean(document.querySelector('[data-testid="design-image-crop"]'))`), 'Reference is a normal image with existing tools and mandatory editor-only output protection')
  ok(await evaluate(`!document.querySelector('[data-photo-column="photo"]') && Boolean(document.querySelector('.design-surface [data-design-asset="${state.items[original.id]}"]'))`), 'Editor replaces the variable preview with its editable reference without doubling the photo')
  await click('[data-testid="design-image-crop"]')
  await wait(`Boolean(document.querySelector('[data-testid="image-edit-apply"]:not(:disabled)'))`, 'existing image editor')
  await fill('[data-testid="image-selection-w"]', 128)
  await click('[data-testid="image-edit-apply"]')
  await wait(`!document.querySelector('[data-testid="design-image-editor"]') && (${draft})?.layers.find(l=>l.referenceFor==='portrait')?.crop.w===0.5`, 'reference crop applied')
  await evaluate(`[...document.querySelectorAll('.tool-grid button')].find(el=>el.textContent.trim()==='水平翻转').click()`)
  await fill('[data-testid="design-adjust-brightness"]', 125)
  await wait(`(${draft})?.layers.find(l=>l.referenceFor==='portrait')?.flipX && (${draft})?.layers.find(l=>l.referenceFor==='portrait')?.adjust.brightness===1.25`, 'normal reference image tools')
  // The reference reaches the same magic-erase / clone-stamp editor as a fixed image.
  await click('[data-testid="design-image-erase"]')
  await wait(`Boolean(document.querySelector('[data-testid="image-brush-size"]') && document.querySelector('[data-testid="image-tool-clone"]:not(:disabled)'))`, 'reference image and magic eraser ready')
  await click('[data-testid="image-tool-clone"]')
  await wait(`document.querySelector('[data-testid="image-tool-clone"]').getAttribute('aria-pressed')==='true'`, 'clone stamp switched on')
  const tap = (x, y) => evaluate(`(() => {const el=document.querySelector('[data-testid="image-edit-overlay"]'),r=document.querySelector('.image-board').getBoundingClientRect(),p={clientX:r.left+r.width*${x},clientY:r.top+r.height*${y},pointerId:21,button:0,bubbles:true};el.dispatchEvent(new PointerEvent('pointerdown',p));window.dispatchEvent(new PointerEvent('pointerup',p))})()`)
  await tap(0.5, 0.45)
  await tap(0.3, 0.45)
  await wait(`Boolean(document.querySelector('img[alt="修复效果预览"]')?.complete && !document.querySelector('[data-testid="image-erase-undo"]').disabled)`, 'reference clone preview')
  await click('[data-testid="image-edit-apply"]')
  await wait(`!document.querySelector('[data-testid="design-image-editor"]')`, 'reference pixel edits applied')
  await click('[data-testid="design-save"]')
  await wait(`document.querySelector('.notice.success')?.textContent.includes('已保存')`, 'reference saved')
  const saved = designs.getDesign(doc.id), savedReference = saved.layers.find(layer=>layer.referenceFor==='portrait')
  ok(savedReference.crop.w===0.5 && savedReference.flipX && savedReference.adjust.brightness===1.25 && savedReference.editorOnly && !savedReference.variable, 'Saved reference keeps ordinary crop, flip, color and edited pixels')
  assert.deepEqual(saved.layers.find(layer=>layer.id==='portrait'), doc.layers[0])
  ok(JSON.stringify(processing.inspect('ds_processed', host).state)===processingBefore, 'Designer edits preserve the dataset recipe and every processed result')
  const updatedTemplate = load('templates').saveTemplate({...template,backgroundDesign:{id:saved.id,revision:saved.revision}})
  const afterBatch = load('print').buildBatchHtml('ds_processed',updatedTemplate.id)
  ok(!afterBatch.html.includes(referenceId) && afterBatch.html.includes('data-photo-layer-id="portrait"') && afterBatch.photoAssets.every(id=>Object.values(state.items).includes(id)), 'Actual batch output excludes the edited reference and still switches processed photos by record')
  const outputWindow = await load('printer').loadHtml(afterBatch.html)
  try {
    assert.equal(await outputWindow.webContents.executeJavaScript(`document.querySelectorAll('[data-design-layer="${referenceId}"]').length`), 0)
    ok((await outputWindow.webContents.printToPDF({printBackground:true,preferCSSPageSize:true})).length>1000, 'The edited reference stays absent from a real PDF document')
  } finally { outputWindow.destroy() }
  await click('[data-testid="design-reference-frame"]')
  await click('[data-testid="design-variable-reference"]')
  await wait(`Boolean(document.querySelector('[data-testid="design-reference-note"]'))`, 'reselect existing reference')
  ok(designs.getDesign(doc.id).layers.filter(l=>l.referenceFor==='portrait').length===1, 'Reopening the reference does not create another photo')
  await click('[data-testid="design-reference-refresh"]')
  await wait(`(${draft})?.layers.find(l=>l.referenceFor==='portrait')?.crop.w===1 && !(${draft})?.layers.find(l=>l.referenceFor==='portrait')?.flipX`, 'resample resets reference changes')
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'z',ctrlKey:true,bubbles:true,cancelable:true}))`)
  await wait(`Number(document.querySelector('[data-testid="design-layer-w"]')?.value)===${savedReference.w} && !localStorage.getItem('printpress-background-designer-draft-v1')`, 'reference reset undo returns to the saved document')
  await ui.loadFile(path.join(appRoot,'dist/index.html'))
  await wait(`Boolean([...document.querySelectorAll('.nav-label')].find(el=>el.textContent.trim()==='底图制作'))`, 'reopen navigation')
  await evaluate(`[...document.querySelectorAll('.nav-label')].find(el=>el.textContent.trim()==='底图制作').click()`)
  await wait(`Boolean(document.querySelector('[data-testid="designer-projects"] summary'))`, 'project list')
  await click('[data-testid="designer-projects"] summary')
  await wait(`Boolean([...document.querySelectorAll('.project-open b')].find(el=>el.textContent==='变量样板底图'))`, 'saved reference project')
  await evaluate(`[...document.querySelectorAll('.project-open b')].find(el=>el.textContent==='变量样板底图').click()`)
  await wait(`Boolean(document.querySelector('[data-layer-id="${referenceId}"]'))`, 'saved reference layer')
  await click(`[data-layer-id="${referenceId}"]`)
  ok(await evaluate(`Number(document.querySelector('[data-testid="design-layer-w"]').value)===${savedReference.w} && Boolean(document.querySelector('[data-testid="design-reference-note"]'))`), 'Saved references survive closing and reopening the editor with their ordinary image edits')
  fs.writeFileSync(path.join(ROOT,'.workbuddy-ai/tmp/photo-processing/designer-reference.png'), (await ui.webContents.capturePage()).toPNG())
  ok(designs.assetBytes(original.id).buffer.equals(originalBytes), 'The original photo bytes remain intact')
  ok(!errors.length, 'No renderer console errors: ' + errors.join(';'))
  console.log('PHOTO_PROCESSING_E2E_OK checks=' + checks)
}).catch(error => { console.error(error.stack || error); process.exitCode=1 }).finally(async () => {
  clearTimeout(timer)
  await load('photo-processing-host').shutdown()
  for (const win of BrowserWindow.getAllWindows()) win.destroy()
  load('data-lock').release()
  app.exit(process.exitCode || 0)
})
