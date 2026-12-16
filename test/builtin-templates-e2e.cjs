// npm run build && npm run test:builtin-templates-e2e -- --sample
const { app, BrowserWindow, ipcMain, protocol, session, nativeImage } = require('electron')
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict')
const root = path.resolve(__dirname, '..')
const tmp = fs.mkdtempSync(path.join(__dirname, '.tmp-templates-'))
process.env.PRINTPRESS_DATA_DIR = path.join(tmp, 'data')
app.setPath('userData', path.join(tmp, 'userData'))
app.disableHardwareAcceleration()
app.commandLine.appendSwitch('in-process-gpu')
app.on('window-all-closed', () => {})
protocol.registerSchemesAsPrivileged([{ scheme: 'pp', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }])
const printer = require('../electron/printer.cjs')
const engine = require('../electron/render-engine.cjs')
const templates = require('../electron/templates.cjs')
const { mergePdfs, countPdfPagesFromFile } = require('../electron/pdf-merge.cjs')
const { fontRules } = require('../electron/builtin-fonts.cjs')
const sample = process.argv.includes('--sample')

async function writeSample(pages, pictures) {
  const dir = path.join(root, 'release')
  fs.mkdirSync(dir, { recursive: true })
  const merged = path.join(dir, '批印坊-内置模板样张.pdf')
  await mergePdfs(pages, merged)
  assert.equal(countPdfPagesFromFile(merged), 5)
  const html = `<!doctype html><meta charset="utf-8"><style>
    ${fontRules(new Set(['PP-NotoSansSC', 'PP-NotoSerifSC'])).join('\n')}
    *{box-sizing:border-box}body{margin:0;font:14px 'PP-NotoSansSC';color:#203936}
    .page{width:800px;height:1040px;background-image:linear-gradient(#f6f6f1,#efeee8);padding:26px 32px}
    header,footer,figcaption{display:flex;align-items:center;justify-content:space-between}
    header{border-top:2px solid;padding:13px 0 19px;letter-spacing:2px;font:700 22px 'PP-NotoSerifSC'}
    span,footer{font:12px 'PP-NotoSansSC';letter-spacing:1px;color:#536962}
    main{display:grid;grid-template-columns:1fr 1fr;gap:20px}
    figure{margin:0}figure:nth-child(3){grid-column:1/-1}
    img{width:100%;display:block;box-shadow:0 3px 11px #1a29251c}
    figcaption{padding:8px 0 0;font-weight:600}
    footer{border-top:1px solid #788883;margin-top:20px;padding-top:11px}
  </style><div class="page"><header>批印坊　内置模板<span>PRINTPRESS　 /　 01 — 05</span></header>
  <main>${pictures.map(({ tpl, image }, i) => `<figure>
    <img src="${image}"><figcaption>0${i+1}　${tpl.name}<span>${tpl.format}</span></figcaption>
    </figure>`).join('')}</main>
  <footer>示例名单排版效果<span>桌牌、参会证与座位贴展示单件效果</span></footer></div>`
  await printer.exportPng(html, path.join(dir, '批印坊-内置模板预览.png'), { widthMm: 800 / 96 * 25.4, heightMm: 1040 / 96 * 25.4, dpi: 150 })
}

async function verifyPicker() {
  require('../electron/ipc.cjs').registerIpc()
  ipcMain.handle('app:meta', () => ({ version: 'test' }))
  const win = new BrowserWindow({ show: false, width: 1280, height: 850, useContentSize: true, enableLargerThanScreen: true, webPreferences: {
    preload: path.join(root, 'electron/preload.cjs'), sandbox: false, contextIsolation: true, offscreen: true, backgroundThrottling: false,
  } })
  const evaluate = code => win.webContents.executeJavaScript(code)
  async function waitFor(expr) {
    for (let i = 0; i < 100; i++) {
      if (await evaluate(expr)) return
      await new Promise(resolve => setTimeout(resolve, 60))
    }
    throw Error(expr + ' ' + await evaluate(`document.querySelector('[role="alert"]')?.textContent || ''`))
  }
  await win.loadFile(path.join(root, 'dist/index.html'))
  await waitFor(`!!document.querySelector('[data-testid="onboard-preview-demo"]')`)
  await evaluate(`document.querySelector('[data-testid="onboard-preview-demo"]').click()`)
  await waitFor(`!!document.querySelector('.preview-frame')?.contentDocument?.querySelector('.page .pf')`)
  assert.ok(await evaluate(`document.querySelector('.toolbar-row-template').textContent.includes('示例名单')`), '首启一步预览示例名单')
  assert.equal(require('../electron/print.cjs').listJobs().length, 0, '示例预览不会自动出片')
  assert.equal(require('../electron/store.cjs').loadJson('settings').onboarded, true)
  await evaluate(`[...document.querySelectorAll('.nav-label')].find(el => el.textContent.trim() === '模板').click()`)
  await waitFor(`[...document.querySelectorAll('.tpl-item .tpl-preview')].filter(el => el.naturalWidth > 0).length === 5`)
  for (const [i, entry] of templates.listTemplates().entries()) {
    await evaluate(`document.querySelectorAll('.tpl-item')[${i}].click()`)
    await waitFor(`document.querySelector('.tpl-item.active .tpl-name')?.textContent === ${JSON.stringify(entry.name)}
      && [...document.querySelectorAll('img.canvas-bg')].some(img => img.src.endsWith(${JSON.stringify(entry.preview)}) && img.naturalWidth > 0)`)
  }
  const original = templates.getTemplate(templates.listTemplates()[1].id)
  await evaluate(`document.querySelectorAll('.tpl-item')[1].click()`)
  await waitFor(`document.querySelector('img.canvas-bg')?.src.endsWith(${JSON.stringify(original.background)})`)
  await evaluate(`document.querySelector('[data-testid="tpl-edit-background"]').click()`)
  await waitFor(`Boolean(document.querySelector('[data-testid="design-apply"]') && document.querySelector('[data-layer-id]'))`)
  await waitFor(`document.querySelector('.project-meta')?.textContent.includes('1 个图层')`)
  for (const width of [960, 1051, 1181, 1280, 1440]) {
    win.setContentSize(width, 860)
    await new Promise(resolve => setTimeout(resolve, 260))
    assert.ok(await evaluate(`(() => {
      const rect = s => document.querySelector(s).getBoundingClientRect()
      return rect('.project-name').right <= rect('.page-header__actions').left
        && rect('[data-testid="design-apply"]').right <= innerWidth
        && rect('.canvas-toolbar').right <= rect('.inspector').left
        && rect('.canvas-toolbar button[title="放大"]').right <= rect('.canvas-toolbar').right
    })()`), '保存按钮、工程名称和画布缩放控件在 ' + width + 'px 下可见')
    const blocked = await evaluate(`(() => {
      const workspace = document.querySelector('.designer-workspace')
      const previous = workspace.style.getPropertyValue('--tools-w')
      const toolbar = document.querySelector('.canvas-toolbar')
      const blocked = []
      for (const size of [previous, '420px']) {
        workspace.style.setProperty('--tools-w', size)
        if (toolbar.scrollWidth > toolbar.clientWidth) blocked.push(size + ' 横向溢出')
        for (const control of toolbar.querySelectorAll(':scope > button:not(:disabled), .board-zoom, .guide-panel > summary')) {
          const { x, y, width, height } = control.getBoundingClientRect()
          if (!control.contains(document.elementFromPoint(x + width / 2, y + height / 2)))
            blocked.push(size + ' ' + (control.title || control.className))
        }
      }
      workspace.style.setProperty('--tools-w', previous)
      return blocked
    })()`)
    assert.deepEqual(blocked, [], width + 'px 下拉宽工具面板后仍能直接操作画布工具栏')
  }
  await evaluate(`document.querySelector('[data-testid="design-layout-toggle"]').click()`)
  await waitFor(`(() => {
    const snap = document.querySelector('[data-testid="design-snap"]')
    const r = snap.getBoundingClientRect()
    return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === snap
  })()`)
  await evaluate(`document.querySelector('[data-testid="design-layout-toggle"]').click()`)
  if (sample) {
    const screenshot = await win.webContents.capturePage()
    fs.writeFileSync(path.join(root, 'release', '批印坊-底图制作.png'), screenshot.resize({ width: 1440 }).toPNG())
  }
  await evaluate(`document.querySelector('[data-testid="design-apply"]').click()`)
  await waitFor(`Boolean(document.querySelector('.template-view .canvas-design, .editor .canvas-design'))`)
  const designs = require('../electron/designs.cjs')
  const doc = designs.getDesign(designs.listDesigns()[0].id)
  assert.equal(doc.layers[0].locked, true)
  const asset = doc.assets[doc.layers[0].assetId]
  assert.equal(asset.width, Math.ceil(original.pageSize.w * 300 / 25.4))
  assert.equal(asset.height, Math.ceil(original.pageSize.h * 300 / 25.4))
  assert.deepEqual(templates.getTemplate(original.id), original)
  win.destroy()
}

async function run() {
  require('../electron/media-protocol.cjs').registerMediaProtocol(session.defaultSession)
  require('../electron/store.cjs').saveJson('settings', { onboarded: false })
  const result = require('../electron/seed-demo.cjs').seedIfFirstRun(path.join(root, 'build/seed'))
  assert.equal(result.templates, 5, result.reason)
  const ds = require('../electron/dataset.cjs').getDataset(result.datasetId)
  const pages = [], pictures = []
  for (const entry of templates.listTemplates()) {
    const tpl = templates.getTemplate(entry.id)
    const layout = engine.resolveLayout(tpl.layout, tpl.pageSize)
    const rows = ds.rows.slice(0, layout.perPage || 1)
    const html = engine.buildHtml(tpl, rows, { withToolbar: false })
    assert.match(html, /data:image\/svg\+xml;base64/)
    const win = await printer.loadHtml(html)
    const bounds = await win.webContents.executeJavaScript(`[...document.querySelectorAll('.pf')].map(el => {
      const p = el.parentElement.getBoundingClientRect(), r = el.getBoundingClientRect()
      return [r.left-p.left, r.top-p.top, p.right-r.right, p.bottom-r.bottom]
    })`)
    win.destroy()
    assert.equal(bounds.length, rows.length * tpl.fields.length * (layout.fold ? 2 : 1))
    assert.ok(bounds.flat().every(margin => margin >= 0), entry.name + ' 字段越界')
    const filename = path.join(tmp, tpl.id + '.pdf')
    await printer.exportPdf(html, filename)
    assert.equal(countPdfPagesFromFile(filename), 1, entry.name)
    pages.push(filename)
    if (sample) {
      const png = path.join(tmp, tpl.id + '.png')
      await printer.exportPng(html, png, { widthMm: tpl.pageSize.w, heightMm: tpl.pageSize.h, dpi: 150, cropToCell: tpl.layout?.mode === 'grid' })
      let image = nativeImage.createFromBuffer(fs.readFileSync(png))
      if (layout.fold) {
        const { width, height } = image.getSize()
        image = image.crop({ x: 0, y: Math.ceil(height / 2) + 2, width, height: Math.floor(height / 2) - 2 })
      }
      pictures.push({ tpl, image: image.toDataURL() })
    }
    console.log(tpl.name, rows.length, '条', bounds.length, '个字段')
  }
  if (sample) await writeSample(pages, pictures)
  await verifyPicker()
  console.log('BUILTIN_TEMPLATES_OK', pages.length)
}

const timer = setTimeout(() => app.exit(1), 100000)
app.whenReady().then(run).then(() => {
  clearTimeout(timer)
  try { fs.rmSync(tmp, { force: true, recursive: true }) }
  catch (err) { if (!['EPERM', 'EBUSY', 'ENOTEMPTY'].includes(err.code)) throw err }
  app.exit(0)
}).catch(err => { console.error(err); app.exit(1) })
