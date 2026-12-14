// v3 全量替换系统模板。开发态读取 build/seed，安装后读取 resources/seed。
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { loadJson, saveJson, resolveInsideDataDir } = require('./store.cjs')
const dataset = require('./dataset.cjs')
const templates = require('./templates.cjs')
const catalog = require('./builtin-templates.cjs')

const SEED_VERSION = 3

const DEMO_ROWS = [
  ['姓名', '单位', '部门', '职务', '班级', '考场', '座位号', '奖项', '日期'],
  ['张明远', '市第一实验小学', '美术组', '参赛选手', '六年级一班', '第1考场', '05', '金奖', '2026-06-01'],
  ['李思涵', '市第一实验小学', '美术组', '参赛选手', '六年级一班', '第1考场', '12', '一等奖', '2026-06-01'],
  ['王雨桐', '少年宫美术班', '教务处', '参赛选手', '素描班', '第2考场', '03', '一等奖', '2026-06-01'],
  ['陈嘉树', '少年宫美术班', '美术组', '参赛选手', '水彩班', '第2考场', '08', '二等奖', '2026-06-01'],
  ['刘一诺', '阳光培训机构', '教学部', '参赛选手', '创意班', '第3考场', '01', '二等奖', '2026-06-01'],
  ['赵清越', '阳光培训机构', '教学部', '参赛选手', '国画班', '第3考场', '07', '金奖', '2026-06-01'],
  ['孙梓萱', '春蕾艺术学校', '美术部', '参赛选手', '漫画班', '第1考场', '21', '一等奖', '2026-06-01'],
  ['周子墨', '春蕾艺术学校', '美术部', '参赛选手', '素描班', '第2考场', '15', '三等奖', '2026-06-01'],
  ['吴若曦', '启航教育', '教学部', '参赛选手', '水彩班', '第3考场', '19', '二等奖', '2026-06-01'],
  ['郑昊然', '启航教育', '教学部', '参赛选手', '创意班', '第1考场', '30', '一等奖', '2026-06-01'],
  ['冯雅琪', '星辉书画社', '创作部', '参赛选手', '国画班', '第2考场', '26', '金奖', '2026-06-01'],
  ['蒋承志', '星辉书画社', '创作部', '参赛选手', '书法班', '第3考场', '11', '二等奖', '2026-06-01'],
]

// 兼容尚未写入 origin 的早期版本。只认原名、原底图或原拼版规格且从未编辑的记录。
// 明确的用户模板有权与旧版或新版同名，不能根据名称把它锁定或删除。
const oldLayouts = new Map([
  ['奖状（横版 A4）', 'award-landscape'],
  ['荣誉证书（横版 A4）', 'cert-landscape'],
  ['证书（竖版 A4）', 'cert-portrait'],
  ['聘书（竖版 A4）', 'cert-portrait'],
  ['邀请函（横版 A4）', 'invite-landscape'],
  ['会议桌牌（台签 200×100，A4 两联）', '200×100'],
  ['考场座位贴（90×60，A4 八联）', '90×60'],
  ['胸卡参会证（85×54，A4 十联）', '85×54'],
  ['工作证卡贴（85×54，A4 十联）', '85×54'],
  ['姓名贴纸（50×30，A4 三十六联）', '50×30'],
])
function isLegacy(t) {
  if (t.origin === 'builtin') return true
  if (t.origin || t.backgroundDesign || t.updatedAt !== t.createdAt || !/^(示例|常用)·/.test(t.name)) return false
  const spec = oldLayouts.get(t.name.slice(3))
  if (!spec) return false
  if (t.background) return t.background === 'print-bg/demo-' + spec + '.svg'
  return t.layout?.mode === 'grid' && spec === t.layout.itemW + '×' + t.layout.itemH
}

// 旧版底图可能已被用户另存为常用模板或在外部改过。仅回收字节与发布版一致的无引用文件。
const retired = {
  'award-landscape': 'ca6ab6e066a89872870d2432ab6832ab5ec23bc04cfedd7ab6e5f828569f94b3',
  'cert-landscape': 'a0bb792e4fa1c8b2896c880f7a1d7b92fa51e21b402dd9060b8e89b4b36725bc',
  'cert-portrait': '23a44877d763de662da92da9d60bff36aac715dff5385f0bfcf478589dfd3a03',
  'invite-landscape': 'e1b8aeb60b9f3dfee7ac01c5da09f06e9c1606cb6f35416d65f598fb85384b1b',
}
function cleanRetired(references) {
  const keep = new Set(references.map(rel => path.basename(String(rel).replaceAll('\\', '/')).toLowerCase()))
  for (const [key, expected] of Object.entries(retired)) {
    const file = 'demo-' + key + '.svg'
    if (keep.has(file)) continue
    try {
      const dest = resolveInsideDataDir('print-bg/' + file)
      if (!fs.lstatSync(dest).isFile()) continue
      const content = fs.readFileSync(dest, 'utf8').replaceAll('\r\n', '\n')
      if (crypto.createHash('sha256').update(content).digest('hex') === expected) fs.unlinkSync(dest)
    } catch (err) {
      if (err.code !== 'ENOENT') console.warn('跳过旧版示例底图清理', file, err.code)
    }
  }
}

function installBackgrounds(seedDir) {
  const dir = resolveInsideDataDir('print-bg')
  fs.mkdirSync(dir, { recursive: true })
  if (fs.lstatSync(dir).isSymbolicLink()) throw Error('示例底图目录不能是链接')
  return catalog.map(template => {
    let { background } = template
    const source = path.join(seedDir, background)
    let dest = resolveInsideDataDir(background)
    const svg = fs.readFileSync(source, 'utf8').replaceAll('\r\n', '\n')
    if (!svg.startsWith('<svg ') || !svg.trimEnd().endsWith('</svg>')) throw Error('内置底图不完整 ' + background)
    // 同名自定义文件或上次中断留下的残片不覆盖。固定后缀使重试复用同一份资源。
    if (fs.existsSync(dest) && (!fs.lstatSync(dest).isFile() || fs.readFileSync(dest, 'utf8').replaceAll('\r\n', '\n') !== svg)) {
      const digest = crypto.createHash('sha256').update(svg).digest('hex').slice(0, 16)
      background = background.replace('.svg', '-' + digest + '.svg')
      dest = resolveInsideDataDir(background)
    }
    if (!fs.existsSync(dest)) fs.copyFileSync(source, dest, fs.constants.COPYFILE_EXCL)
    if (!fs.lstatSync(dest).isFile() || fs.readFileSync(dest, 'utf8').replaceAll('\r\n', '\n') !== svg) {
      throw Error('内置底图文件冲突 ' + background)
    }
    return { ...template, background }
  })
}

function ensureDemoDataset() {
  const list = dataset.listDatasets()
  const keys = new Set(catalog.flatMap(t => t.fields.map(f => f.column)))
  // 用导入来源和原始示例数据识别，改过显示名称仍可复用。正式名单即使同名也不改列开关。
  for (const entry of list) {
    if (entry.source?.type !== 'demo' && !/^示例名单(-扩展)?\.csv$/.test(entry.source?.fileName)) continue
    const ds = dataset.getDataset(entry.id)
    if (ds.rows.length !== DEMO_ROWS.length - 1 || !ds.rows.every((row, i) =>
      DEMO_ROWS[0].every((key, j) => row[key] === DEMO_ROWS[i+1][j]))) continue
    for (const c of ds.columns) {
      if (keys.has(c.key) && !c.printOn) dataset.setColumnPrint(entry.id, c.key, true)
    }
    return entry
  }
  const names = new Set(list.map(d => d.name))
  let name = '示例名单'
  for (let n = 2; names.has(name); n++) name = '示例名单（' + n + '）'
  return dataset.createDemoDataset(DEMO_ROWS, name, keys)
}

function seedIfFirstRun(seedDir) {
  const settings = loadJson('settings') || {}
  const ver = Number(settings.seedVersion) || (settings.demoSeeded ? 1 : 0)
  try {
    if (ver >= SEED_VERSION) {
      if (ver === SEED_VERSION) templates.markLegacyBuiltinTemplates(catalog.map(t => t.id))
      return { seeded: false, reason: 'already' }
    }
    const installed = installBackgrounds(seedDir)
    const ds = ensureDemoDataset()
    const keep = templates.replaceBuiltinTemplates(installed, ds.id, isLegacy)
    saveJson('settings', { ...settings, demoSeeded: true, seedVersion: SEED_VERSION })
    cleanRetired(keep)
    return { seeded: true, migrated: ver > 0, datasetId: ds.id, templates: catalog.length }
  } catch (err) {
    // 不写版本号，下次启动可安全重试。
    return { seeded: false, reason: String(err.message || err) }
  }
}

module.exports = { seedIfFirstRun, SEED_VERSION }
