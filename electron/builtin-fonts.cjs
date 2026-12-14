// Stable aliases keep templates independent of OS fonts and similarly named uploads.
const path = require('path')
const fs = require('fs')
const directory = path.join(__dirname, 'builtin-fonts')
const catalog = [
  ['NotoSansSC', 'Noto 黑体', '名单正文', '100 900'],
  ['NotoSerifSC', 'Noto 宋体', '证书奖状', '200 900'],
  ['LXGWWenKai', '霞鹜文楷', '邀请寄语'],
  ['MaShanZheng', '马善政毛笔楷书', '书法题字'],
  ['ZCOOLQingKeHuangYou', '站酷庆科黄油体', '海报标题'],
].map(([id, label, usage, weight = '400']) => Object.freeze({
  family: 'PP-' + id, file: id + '.ttf', url: 'pp://media/builtin-fonts/' + id + '.ttf',
  label, usage, weight,
}))
const builtinFonts = Object.freeze(catalog)
function fontPath(file) {
  if (!builtinFonts.some(font => font.file === file)) throw Error('未知内置字体')
  return path.join(directory, file)
}
function isBuiltin(family) {
  return builtinFonts.some(font => font.family.toLowerCase() === String(family).toLowerCase())
}
function fontRules(want) {
  return builtinFonts.filter(font => want?.has(font.family)).map(font =>
    `@font-face { font-family:'${font.family}'; font-weight:${font.weight}; src:url('${font.url}') format('truetype'); }`)
}

// Each archive must open independently of the app. Keep the variable axes,
// shaping features and composite glyphs while retaining just the text printed.
// The instance owns all allocations and is released after this one document.
let subsetModule
function subsetFont(bytes, codepoints) {
  subsetModule ||= new WebAssembly.Module(fs.readFileSync(require.resolve('harfbuzzjs/dist/harfbuzz-subset.wasm')))
  const hb = new WebAssembly.Instance(subsetModule).exports
  hb._initialize()
  const input = hb.hb_subset_input_create_or_fail()
  const address = hb.malloc(bytes.length)
  if (!input || !address) throw Error('字体子集内存不足')
  new Uint8Array(hb.memory.buffer, address, bytes.length).set(bytes)
  const blob = hb.hb_blob_create(address, bytes.length, 1, 0, 0) // HB_MEMORY_MODE_READONLY
  const face = hb.hb_face_create(blob, 0)
  const chars = hb.hb_subset_input_unicode_set(input)
  for (const code of codepoints) hb.hb_set_add(chars, code)
  const subset = hb.hb_subset_or_fail(face, input)
  if (!subset) throw Error('字体子集生成失败')
  const result = hb.hb_face_reference_blob(subset)
  const length = hb.hb_blob_get_length(result)
  const offset = hb.hb_blob_get_data(result, 0)
  if (!offset || !length) throw Error('字体子集为空')
  return Buffer.from(hb.memory.buffer, offset, length)
}

function embedArchiveFonts(head, body) {
  const used = builtinFonts.filter(font => head.includes(`url('${font.url}')`))
  if (!used.length) return head
  // Only renderer-generated markup reaches this function. Skip attributes
  // (including image data) and decode the entities emitted by escapeHtml.
  const text = body.replace(/<[^>]*>/g, '').replaceAll('&lt;', '<').replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&amp;', '&')
  const codes = new Set([32])
  for (const character of text) codes.add(character.codePointAt(0))
  for (const font of used) {
    const bytes = fs.readFileSync(fontPath(font.file))
    let subset
    try { subset = subsetFont(bytes, codes) }
    catch (error) {
      console.warn('字体子集生成失败，归档改用完整字体', font.label, error.message)
      subset = bytes
    }
    head = head.replace(`url('${font.url}')`, `url('data:font/ttf;base64,${subset.toString('base64')}')`)
  }
  return head
}
module.exports = { builtinFonts, fontPath, isBuiltin, fontRules, embedArchiveFonts }
