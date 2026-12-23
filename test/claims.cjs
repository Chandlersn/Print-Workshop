// I-52 核对公开文档中的操作数、测试数量、契约条数及本地链接。
// 历史数字仅在标注日期的行上豁免。私人笔记不参与检查。
const { marked } = require('marked')
const assert = require('assert/strict')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf-8')
const exists = (rel) => fs.existsSync(path.join(ROOT, rel))

let passed = 0
function check(label, run) {
  try { run(); passed++; console.log(`  ok - ${label}`) }
  catch (err) { console.error(`  FAIL - ${label}\n    ${err.message}`); process.exitCode = 1 }
}

// ---------------------------------------------------------------- 实测来源

/** 操作注册表：OPS 里形如 `  'ns:name': {` 的键即一个操作（命名空间前缀让这个模式在全文里足够特异） */
const KNOWN_NAMESPACES = [
  'app', 'asset', 'catalog', 'dataset', 'design', 'font', 'job', 'photo', 'print', 'project', 'store', 'template',
]
function measureOps() {
  const api = read('electron/api.cjs')
  assert.ok(api.includes('const OPS = {'), 'api.cjs 里必须存在 `const OPS = {`（唯一权威源）')
  const names = [...api.matchAll(/^\s{2}'([a-z][a-z0-9]*:[A-Za-z][A-Za-z0-9_]*)':\s*\{/gm)].map((m) => m[1])
  assert.ok(names.length > 0, '注册表里一个操作都没解析出来——正则失效了')
  return { names, byNamespace: names.reduce((acc, n) => { const ns = n.split(':')[0]; acc[ns] = (acc[ns] || 0) + 1; return acc }, {}) }
}

/**
 * 测试套件数：`npm test` 链里挂载的 `node test/*` 段数。
 * 口径与 `test/api-cli.cjs` 里那条动态守卫**必须一致**（它用 describe() 算操作数、用同一套
 * 正则算套件数），否则 README 会被两个口径夹在中间，怎么改都红。
 */
function measureSuites() {
  const pkg = JSON.parse(read('package.json'))
  const chain = String(pkg.scripts && pkg.scripts.test || '')
  assert.ok(chain, 'package.json 必须有 scripts.test')
  return chain.split('&&').filter((s) => /node\s+test\//.test(s)).length
}

/** 不变量条数：契约文档里的 `### I-NN` 标题数 */
function measureInvariants() {
  const doc = read('docs/不变量契约.md')
  return (doc.match(/^### I-\d+\b/gm) || []).length
}

// ---------------------------------------------------------------- 文档口径

/** `.gitignore` 里被忽略的 docs/ 条目 → 私人资产（本地笔记，不参与对外口径核对） */
function ignoredDocEntries() {
  return read('.gitignore')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#') && l.startsWith('docs/'))
}
function isPrivateDoc(rel) {
  const norm = rel.replace(/\\/g, '/')
  return ignoredDocEntries().some((entry) => {
    const e = entry.replace(/\\/g, '/')
    return e.endsWith('/') ? norm.startsWith(e) : norm === e
  })
}

/** 当前口径文档：读者拿它当「现在是什么样」，一个数字都不许错 */
const CURRENT_DOCS = ['README.md', 'docs/使用说明.md', 'docs/底图制作使用说明.md']

const CLAIM_PATTERNS = [
  { kind: '操作数', re: /(\d+)\s*个操作/g },
  // 口径与 api-cli.cjs 一致：`48 套件` 与 `48 个套件` 都算
  { kind: '套件数', re: /(\d+)\s*个?(?:测试)?套件/g },
  { kind: '不变量条数', re: /(\d+)\s*条不变量/g },
]

/**
 * 行内自带日期的宣称算「当时的记录」而不是「当前口径」：
 * 设计文档里常见「（2026-10-01；12 套件 339 项领域测试）」这种进度快照，
 * 数字本来就该停在当时——改数字反而是篡改记录。
 */
const DATED_LINE = /\b20\d\d-\d\d-\d\d\b|\b20\d\d\s*年\s*\d+\s*月/

/** 抓一份文档里所有数字型宣称（带行号与原文片段，失败信息要能直接定位） */
function claimsIn(rel) {
  const found = []
  read(rel).split(/\r?\n/).forEach((line, i) => {
    for (const p of CLAIM_PATTERNS) {
      const re = new RegExp(p.re.source, 'g')
      let m
      while ((m = re.exec(line))) {
        found.push({
          doc: rel,
          line: i + 1,
          kind: p.kind,
          value: Number(m[1]),
          dated: DATED_LINE.test(line),
          text: line.trim().slice(0, 90),
        })
      }
    }
  })
  return found
}

// 与仓库目录对应，跳过不公开的本地笔记和宣传素材。
const publicDocs = fs.readdirSync(path.join(ROOT, 'docs'), { withFileTypes: true })
  .filter(d => d.isFile() && d.name.endsWith('.md'))
  .map(d => 'docs/' + d.name)
  .filter(rel => !isPrivateDoc(rel))

// 用应用内帮助使用的解析器，避免把示例代码里的链接当正文。
function localLinks(doc) {
  const links = []
  marked.walkTokens(marked.lexer(read(doc)), token => {
    if (token.type === 'link' || token.type === 'image') links.push(token.href)
    if (token.type === 'html') {
      for (const m of token.raw.matchAll(/(?:href|src)=["']([^"']+)["']/gi)) links.push(m[1])
    }
  })
  return links.filter(href => !/^(?:[a-z][\w+.-]*:|\/\/)/i.test(href)).map(href => {
    const [name, anchor] = href.split('#')
    const target = name ? path.posix.normalize(path.posix.join(path.posix.dirname(doc), decodeURIComponent(name))) : doc
    return { target, anchor: decodeURIComponent(anchor || ''), href }
  })
}

function headingIds(doc) {
  return marked.lexer(read(doc)).filter(t => t.type === 'heading')
    .map(t => t.text.toLowerCase().replace(/[^\p{L}\p{M}\p{N} _-]/gu, '').replace(/ /g, '-'))
}

console.log('== 1. 唯一权威源：注册表 / test 链 / 契约文档都能实测 ==')

check('OPS 注册表解析出的命名空间均已登记', () => {
  const { names, byNamespace } = measureOps()
  const unknown = Object.keys(byNamespace).filter((ns) => !KNOWN_NAMESPACES.includes(ns))
  assert.deepEqual(unknown, [], `出现未登记的命名空间: ${unknown.join(', ')}——新增命名空间要同步本文件与 README`)
  assert.equal(names.length, new Set(names).size, '操作名出现重复：注册表里一个名字只能有一个实现')
  assert.ok(names.every((n) => /^[a-z]+:[A-Za-z][A-Za-z0-9_]*$/.test(n)), '操作名必须形如 ns:name')
})

check('`test/ipc-wiring.cjs` 以 `api.describe()` 动态枚举注册表，不写死操作清单', () => {
  const src = read('test/ipc-wiring.cjs')
  assert.ok(/api\.describe\(\)/.test(src), 'IPC 装配必须从注册表读清单（写死清单就会漏挂新操作）')
})

check('契约文档里 I-NN 条数可实测', () => {
  assert.ok(measureInvariants() > 0, 'docs/不变量契约.md 里一个 `### I-NN` 都没有，正则或文档坏了')
})

console.log('\n== 2. 当前口径文档里的数字必须等于实测 ==')

check('README 声明了操作数，且等于注册表实测值', () => {
  const measured = measureOps().names.length
  const claims = claimsIn('README.md').filter((c) => !c.dated && c.kind === '操作数')
  assert.ok(claims.length > 0, 'README 必须声明操作数（这是它的核心卖点之一，不许悄悄删掉）')
  const bad = claims.filter((c) => c.value !== measured)
  assert.deepEqual(bad.map((c) => `README.md:${c.line} 写 ${c.value}，实测 ${measured}`), [], 'README 的操作数与注册表不一致')
})

check('README 声明了测试套件数，且等于 npm test 链段数', () => {
  const measured = measureSuites()
  const claims = claimsIn('README.md').filter((c) => !c.dated && c.kind === '套件数')
  assert.ok(claims.length > 0, 'README 必须声明套件数')
  const bad = claims.filter((c) => c.value !== measured)
  assert.deepEqual(bad.map((c) => `README.md:${c.line} 写 ${c.value}，实测 ${measured}`), [], 'README 的套件数与 npm test 实际链段数不一致')
})

check('两份使用说明里的数字型宣称同样必须等于实测', () => {
  const measured = { 操作数: measureOps().names.length, 套件数: measureSuites(), 不变量条数: measureInvariants() }
  const bad = CURRENT_DOCS.flatMap((doc) => claimsIn(doc).filter((c) => !c.dated && c.value !== measured[c.kind]))
  assert.deepEqual(bad.map((c) => `${c.doc}:${c.line} 写 ${c.value}，实测 ${measured[c.kind]}`), [], '使用说明与实现不一致')
})

console.log('\n== 3. 检查所有公开文档中的数字、链接与目录 ==')

check('逐行核对所有公开文档，历史实测值需在同一行注明日期', () => {
  const measured = { 操作数: measureOps().names.length, 套件数: measureSuites(), 不变量条数: measureInvariants() }
  const audited = ['README.md', ...publicDocs]
  const bad = []
  const dated = []
  for (const doc of audited) {
    for (const c of claimsIn(doc)) {
      if (c.dated) { dated.push(`${c.doc}:${c.line}`); continue }
      if (c.value !== measured[c.kind]) bad.push(`${c.doc}:${c.line} 写「${c.text}」（${c.kind} 实测 ${measured[c.kind]}）`)
    }
  }
  assert.deepEqual(bad, [], `文档中的数量与实现不符，请核对数据来源或补充历史实测日期（\n    ${bad.join('\n    ')}`)
  if (dated.length) console.log(`    （行内自带日期、按当时的记录豁免：${dated.length} 处：${dated.join('、')}）`)
})

check('项目首页和公开文档中的本地链接、图片与章节锚点有效', () => {
  const broken = []
  for (const doc of ['README.md', ...publicDocs]) {
    for (const { target, anchor, href } of localLinks(doc)) {
      if (target.startsWith('../') || isPrivateDoc(target) || !exists(target)
          || (anchor && target.endsWith('.md') && !headingIds(target).includes(anchor))) {
        broken.push(doc + ' → ' + href)
      }
    }
  }
  assert.deepEqual(broken, [], '失效或不公开的文档引用：' + broken.join('、'))
})

check('文档目录收录全部公开指南与报告', () => {
  const index = 'docs/README.md'
  const targets = new Set(localLinks(index).map(link => link.target))
  assert.deepEqual(publicDocs.filter(doc => doc !== index && !targets.has(doc)), [])
})

console.log('\n== 4. 公开性：契约与 README 必须在仓库里，私人笔记只留本地 ==')

check('.gitignore 覆盖的私人文档不参与对外口径核对（它们的数字只服务本地）', () => {
  const entries = ignoredDocEntries()
  assert.ok(entries.length > 0, '.gitignore 里必须仍能读出被忽略的 docs/ 条目——否则「私人资产」这个分类消失了，本文件的第 4 条判据就失去依据')
  const privateDocs = entries.filter((e) => e.endsWith('.md') && !e.endsWith('/'))
  assert.ok(privateDocs.length > 0, '至少应有一篇被明确归为私人资产的文档')
})

check('README 与不变量契约必须**不被**忽略（对外可信度的前提是文档拿得到）', () => {
  assert.ok(!isPrivateDoc('README.md'), 'README 不能被忽略')
  assert.ok(!isPrivateDoc('docs/不变量契约.md'), '不变量契约是对外承诺，不能被归为私人资产')
  assert.ok(!isPrivateDoc('docs/使用说明.md'), '使用说明不能被忽略')
})

console.log('\n== 5. 自证：本套件与 I-52 都已登记 ==')

check('本套件已挂进 npm test（不挂 = 等于没写）', () => {
  const chain = String(JSON.parse(read('package.json')).scripts.test || '')
  assert.ok(chain.includes('test/claims.cjs'), 'test/claims.cjs 必须出现在 npm test 链里')
})

check('I-52 已登记进契约文档，且守卫指向本文件', () => {
  const doc = read('docs/不变量契约.md')
  assert.ok(/^### I-52\b/m.test(doc), 'docs/不变量契约.md 必须有 I-52 条目')
  const section = doc.slice(doc.search(/^### I-52\b/m))
  assert.ok(section.includes('test/claims.cjs'), 'I-52 必须写清守卫在 test/claims.cjs')
})

check('README 的两个计数在 api-cli.cjs 里另有动态守卫（本套件与它同口径，不行就一起红）', () => {
  const src = read('test/api-cli.cjs')
  assert.ok(/describe\(\)/.test(src), 'api-cli.cjs 必须仍以 describe() 动态取操作数——它是操作数的第二道守卫')
  assert.ok(/个操作/.test(src) && /套件/.test(src), 'api-cli.cjs 必须仍然钉着 README 的操作数与套件数')
})

console.log(`\n对外口径与实现一致性：${passed} 项通过`)
