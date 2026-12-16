const { app, BrowserWindow, ipcMain, protocol, session } = require('electron')
const fs = require('fs'), path = require('path'), assert = require('assert/strict')
const root = path.resolve(__dirname, '..')
const tmp = fs.mkdtempSync(path.join(__dirname, '.tmp-fonts-'))
process.env.PRINTPRESS_DATA_DIR = path.join(tmp, 'data')
app.setPath('userData', path.join(tmp, 'userData'))
app.disableHardwareAcceleration()
app.commandLine.appendSwitch('in-process-gpu')
app.on('window-all-closed', () => {})
protocol.registerSchemesAsPrivileged([{ scheme: 'pp', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }])
const { builtinFonts, fontPath, fontRules } = require('../electron/builtin-fonts.cjs')
const printer = require('../electron/printer.cjs')
const engine = require('../electron/render-engine.cjs')
const text = '春风有信，花开有期'

// Compare actual rasterized glyphs. A successful fonts.ready can still mean
// Chromium silently used a fallback font for an unsupported family.
async function specimens(win) {
  return win.webContents.executeJavaScript(`(async () => {
    const result = []
    const canvas = document.createElement('canvas')
    canvas.width = 540; canvas.height = 85
    const ctx = canvas.getContext('2d')
    for (const { family } of ${JSON.stringify(builtinFonts)}) {
      const style = '40px "' + family + '"'
      const faces = await document.fonts.load(style, '${text}')
      if (faces.length !== 1 || faces[0].status !== 'loaded') throw Error('字体未加载 ' + family)
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      ctx.font = style
      ctx.fillText('${text}', 2, 60)
      result.push(canvas.toDataURL())
    }
    return result
  })()`)
}

function specimenPage() {
  const rules = fontRules(new Set(builtinFonts.map(f => f.family))).join('\n')
  return `<!doctype html><meta charset="utf-8"><style>
    ${rules}
    @page {size: A4; margin:0}
    *{box-sizing:border-box} body{margin:0;background:#fffdf8;color:#243b38;font:11pt "PP-NotoSansSC"}
    main{width:210mm;height:296mm;padding:16mm 17mm 10mm}
    header, footer, small{display:flex;align-items:center;justify-content:space-between}
    header{color:#ac472d;letter-spacing:1.5px;font:700 10pt "PP-NotoSansSC";border-bottom:2px solid;padding-bottom:4mm}
    h1{font:700 28pt "PP-NotoSerifSC";margin:7mm 0 2mm}
    p{font-size:10pt;color:#586e68;margin:0 0 8mm}
    section{display:grid;grid-template-columns:13mm 1fr;align-items:start;padding:5mm 0;border-top:.25mm solid #cbd4cd;height:38mm}
    em{font:500 15pt "PP-NotoSerifSC";color:#b24730}
    small{font-size:10.5pt;font-weight:600} small span{color:#526c65;font-weight:400;font-size:9.5pt}
    .example{font-size:25pt;line-height:1.6;margin-top:1.7mm;white-space:nowrap}
    footer{margin-top:5mm;border-top:.4mm solid;padding-top:4mm;font-size:9pt;color:#546c65}
  </style><main><header>批印坊　/　PRINTPRESS <span>字体样张　01 — 05</span></header>
  <h1>五种中文字体</h1><p>同一句话，同一字号。看笔画的轻重、字面的宽窄，也看数字和汉字如何相配。</p>
  ${builtinFonts.map((f, i) => `<section><em>0${i + 1}</em><div><small>${f.label}<span>${f.usage}</span></small>
    <div class="example" style="font-family:'${f.family}'">${text}　2026</div></div></section>`).join('')}
  <footer>模板字段与底图文字均可选用<span>A4　/　25 pt　/　常规字重</span></footer></main>`
}

const timer = setTimeout(() => app.exit(1), 90000)
app.whenReady().then(async () => {
  require('../electron/media-protocol.cjs').registerMediaProtocol(session.defaultSession)
  require('../electron/store.cjs').saveJson('settings', { onboarded: true, demoSeeded: true })
  require('../electron/ipc.cjs').registerIpc()
  ipcMain.handle('app:meta', () => ({ version: 'test' }))
  assert.equal(builtinFonts.length, 5)
  assert.throws(() => fontPath('../fonts.cjs'))
  const upload = path.join(require('../electron/fonts.cjs').fontUploadDir(), 'UploadTest.ttf')
  fs.copyFileSync(fontPath(builtinFonts[0].file), upload)
  const win = new BrowserWindow({ show: false, width: 900, height: 1220, webPreferences: {
    preload: path.join(root, 'electron/preload.cjs'), sandbox: false, contextIsolation: true, offscreen: true, backgroundThrottling: false,
  } })
  const evaluate = code => win.webContents.executeJavaScript(code)
  await win.loadFile(path.join(root, 'dist/index.html'))
  await evaluate(`[...document.querySelectorAll('.nav-label')].find(el => el.textContent.trim() === '模板').click()`)
  for (let i = 0; i < 150 && !await evaluate(`document.querySelectorAll('[data-testid="builtin-font"]').length === 5`); i++) {
    await new Promise(resolve => setTimeout(resolve, 60))
  }
  assert.equal(await evaluate(`document.querySelectorAll('[data-testid="builtin-font"]').length`), 5)
  const editor = await specimens(win)
  assert.equal(new Set(editor).size, 5, '五款字体应渲染出不同的中文字形')
  const uploaded = `[...document.fonts].filter(f => f.family === 'UploadTest')`
  const switchPage = label => evaluate(`[...document.querySelectorAll('.nav-label')].find(el => el.textContent.trim() === '${label}').click()`)
  async function waitFor(condition) {
    for (let i = 0; i < 150; i++) {
      if (await evaluate(condition)) return
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    throw Error(condition)
  }
  assert.equal(await evaluate(`document.fonts.load('24px UploadTest', '春').then(faces => { window.testFace = faces[0]; return faces.length })`), 1)
  await switchPage('底图制作')
  await waitFor("!!document.querySelector('.design-stage')")
  assert.ok(await evaluate(`${uploaded}.length === 1 && ${uploaded}[0] === window.testFace`), '切换编辑器重用同一个字体实例')
  fs.copyFileSync(fontPath(builtinFonts[1].file), upload)
  await switchPage('模板')
  await waitFor(`${uploaded}.length === 1 && ${uploaded}[0] !== window.testFace`)
  assert.equal(await evaluate(`document.fonts.load('24px UploadTest', '春').then(faces => faces.length)`), 1, '同名替换后只加载新版本')
  require('../electron/fonts.cjs').deleteFont('UploadTest.ttf')
  await switchPage('底图制作')
  await waitFor(`${uploaded}.length === 0`)
  const tpl = { pageSize: { id: 'custom', w: 210, h: 297 }, fields: builtinFonts.map((f, i) => ({
    column: 'name', x: 9, y: 12 + i * 15, fontFamily: f.family, fontSize: 25, bold: i === 1,
  })) }
  const rows = [{ name: text + '　2026 <A&B>' }]
  const live = engine.buildHtml(tpl, rows, { withToolbar: false })
  const printWindow = await printer.loadHtml(live, { partition: 'font-test' })
  const printed = await specimens(printWindow)
  assert.ok(editor.every((value, i) => value === printed[i]), '编辑器和打印窗口字形应一致')
  printWindow.destroy()
  const snapshot = engine.buildHtml(tpl, rows, { withToolbar: true })
  assert.ok(!snapshot.includes('pp://') && Buffer.byteLength(snapshot) < 500000, '可独立回看的归档只嵌入字形子集')
  fs.writeFileSync(path.join(tmp, 'snapshot.html'), snapshot)
  await win.loadFile(path.join(tmp, 'snapshot.html'))
  const archived = await specimens(win)
  assert.ok(editor.every((value, i) => value === archived[i]), '离线归档的五款字体字形应与编辑器一致')
  const pdf = await printer.printToPdfBuffer(specimenPage())
  // Chromium renders variable fonts as Type 3 outlines, static fonts as FontFile2.
  const data = pdf.toString('latin1')
  assert.equal(data.match(/\/Type \/Page\b/g)?.length, 1)
  for (const font of builtinFonts) assert.match(data, new RegExp('/FontName /(?:[A-Z]{6}\\+)?' + font.file.slice(0, -4) + '\\b'))
  if (process.argv.includes('--sample')) {
    const output = path.join(root, 'release')
    fs.mkdirSync(output, { recursive: true })
    fs.writeFileSync(path.join(output, '批印坊-内置字体样张.pdf'), pdf)
    fs.writeFileSync(path.join(tmp, 'sample.html'), specimenPage())
    await win.loadFile(path.join(tmp, 'sample.html'))
    const scale = await evaluate('Math.min(1, innerWidth / 794, innerHeight / 1120)')
    win.webContents.setZoomFactor(scale)
    await evaluate('document.fonts.ready.then(() => true)')
    await new Promise(resolve => setTimeout(resolve, 250))
    const preview = await win.webContents.capturePage({ x: 0, y: 0, width: Math.floor(794 * scale), height: Math.floor(1120 * scale) })
    fs.writeFileSync(path.join(output, '批印坊-内置字体样张.png'), preview.resize({ width: 660 }).toPNG())
  }
  console.log('BUILTIN_FONTS_OK', { fonts: editor.length, html: Buffer.byteLength(snapshot), pdf: pdf.length })
  win.destroy()
  clearTimeout(timer)
  try { fs.rmSync(tmp, { force: true, recursive: true }) }
  catch (err) { if (!['EPERM', 'EBUSY', 'ENOTEMPTY'].includes(err.code)) throw err } // Windows can retain Chromium cache handles until app.exit.
  app.exit(0)
}).catch(err => { console.error(err); app.exit(1) })
