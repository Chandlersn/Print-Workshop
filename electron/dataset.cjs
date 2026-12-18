/**
 * 数据集领域层：导入建档、增删查、列别名、单元格编辑、字段目录派生。
 *
 * 设计原则：
 * - 入口宽松：导入不做校验，能读多少读多少
 * - 过程透明：字段目录带类型推断、填充率、长度提示，只提示不拦截
 * - 工作台可完善：导入后允许直接改数（单元格/行级编辑），编辑即重算列统计，
 *   让「出口把关」（打印前校验）看到的是修完的数据
 * - 用户数据全部是业务数据（与源项目内部台账不同），因此不做硬性
 *   可打印过滤——长文本仅给 suggestSkip 提示，打印与否由用户决定
 */
const path = require('path')
const fs = require('node:fs')
const crypto = require('crypto')
const codePreviews = require('./code-preview-cache.cjs')
const { loadJson, saveJson, resolveInsideDataDir, readOnly } = require('./store.cjs')
const { buildColumns, isReservedKey } = require('./keys.cjs')
const { importGrid } = require('./importer/index.cjs')
const { assertDimensions } = require('./importer/limits.cjs')
const { listSheets, readWorkbookGrids, detectHeaderRow, sliceFromHeader } = require('./importer/excel.cjs')

const STORE_NAME = 'datasets'
let snapshot = null

// 列表、模板、预览和打印反复读取同一份名单。只复用当前文件的只读快照。
// 写入仍走原来的独立副本和原子落盘，失败的编辑也不会污染读者。
const { fileVersion: readVersion } = require('./file-version.cjs')
const fileVersion = () => readVersion(resolveInsideDataDir(STORE_NAME + '.json'))

function freezeData(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return
  Object.freeze(value)
  if (Array.isArray(value)) {
    for (const item of value) freezeData(item)
  } else {
    for (const key of Object.keys(value)) freezeData(value[key])
  }
}

function readAll() {
  const version = fileVersion()
  if (version && version === snapshot?.version) return snapshot.list
  snapshot = null
  const list = loadAll()
  if (version && version === fileVersion()) {
    freezeData(list)
    snapshot = { version, list }
  }
  return list
}

function loadAll() {
  const list = loadJson(STORE_NAME, { expect: 'array' }) || []
  let migrated = false
  for (const ds of list) migrated = ensureRecordIds(ds) || migrated
  if (migrated && readOnly) {
    throw Object.assign(Error('旧名单需要由主进程补齐人员标识'), { maintenance:{ type:'roster' } })
  }
  if (migrated) persistAll(list)
  return list
}

function persistAll(list, { retainSnapshot = false } = {}) {
  snapshot = null
  saveJson(STORE_NAME, list)
  if (retainSnapshot) {
    const version = fileVersion()
    if (version) {
      freezeData(list)
      snapshot = { version, list }
    }
  }
}

function newId(prefix) {
  return `${prefix}_${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`
}

/** Internal row identity is parallel metadata: it never becomes a printable/user column. */
function ensureRecordIds(ds) {
  if (!ds || !Array.isArray(ds.rows)) return false
  const existing = Array.isArray(ds.recordIds) ? ds.recordIds : []
  const seen = new Set()
  const next = ds.rows.map((_, index) => {
    const id = existing[index]
    if (typeof id === 'string' && id && !seen.has(id)) { seen.add(id); return id }
    let generated
    do { generated = newId('row') } while (seen.has(generated))
    seen.add(generated)
    return generated
  })
  if (next.length === existing.length && next.every((id, index) => id === existing[index])) return false
  ds.recordIds = next
  return true
}

function isEmpty(v) {
  return v === null || v === undefined || String(v).trim() === ''
}

/** 类型推断：全非空值均为布尔字面量 → boolean；均可数值化 → number；否则 text */
function inferType(values) {
  const nonEmpty = values.filter((v) => !isEmpty(v))
  if (nonEmpty.length === 0) return { type: 'text', avgLen: 0 }

  const boolSet = new Set(['true', 'false'])
  const isBool = nonEmpty.every((v) => boolSet.has(String(v).trim().toLowerCase()))
  if (isBool) return { type: 'boolean', avgLen: avg(nonEmpty) }

  const isNum = nonEmpty.every((v) => !Number.isNaN(Number(v)))
  if (isNum) return { type: 'number', avgLen: avg(nonEmpty) }

  return { type: 'text', avgLen: avg(nonEmpty) }
}

function avg(values) {
  if (!values.length) return 0
  return Math.round(values.reduce((s, v) => s + String(v).length, 0) / values.length)
}

/** 标准网格 → 数据集建档（类型/填充统计 + 入库），importFromFile 与 importSheets 共用 */
function buildDataset(grid, name, sourceMeta) {
  const headers = grid[0]
  const bodyRows = grid.slice(1)

  const columns = buildColumns(headers)
  const rows = bodyRows.map((r) => {
    const rec = {}
    columns.forEach((col, i) => {
      const v = r[i] === undefined ? '' : String(r[i])
      // 普通键直接赋值；万一撞上原型槽名（keys.cjs 已加前缀，这里是第二道保险），
      // 必须走 defineProperty：`rec['__proto__'] = v` 会被原型 setter 吞掉，整列读回来
      // 是 Object.prototype，出片印成 `[object Object]`（I-53）
      if (isReservedKey(col.key)) {
        Object.defineProperty(rec, col.key, { value: v, enumerable: true, writable: true, configurable: true })
      } else rec[col.key] = v
    })
    return rec
  })

  // 类型与填充统计（过程透明，不拦截）
  columns.forEach((col) => {
    const values = rows.map((r) => r[col.key])
    const { type, avgLen } = inferType(values)
    col.type = type
    col.avgLen = avgLen
    col.filled = values.filter((v) => !isEmpty(v)).length
  })

  const ds = {
    id: newId('ds'),
    name,
    source: sourceMeta,
    columns,
    rows,
    recordIds: rows.map(() => newId('row')),
  }
  return ds
}

function gridToDataset(grid, name, sourceMeta) {
  const ds = buildDataset(grid, name, sourceMeta)
  const list = loadAll()
  list.push(ds)
  persistAll(list)
  return summary(ds)
}

// 示例与文件导入共用建档逻辑，列开关和名单一次落盘，不需要写临时 CSV。
function createDemoDataset(grid, name, printKeys) {
  const ds = buildDataset(grid, name, {
    type: 'demo', fileName: name, importedAt: new Date().toISOString(), batchId: newId('imp'),
  })
  for (const column of ds.columns) column.printOn = printKeys.has(column.key)
  const list = loadAll()
  list.push(ds)
  persistAll(list)
  return summary(ds)
}

/**
 * 导入主流程：文件 → 网格 → 数据集建档入库（CSV / 单表 Excel 快捷路径）。
 * 同一次导入调用共享同一个 batchId（导入会话）：数据页按它分组，
 * 支持一键删除整批——「一次导入的所有工作簿」是一个管理单元。
 */
function importFromFile(filePath, nameOverride) {
  const grid = importGrid(filePath)
  return gridToDataset(grid, nameOverride || path.basename(filePath), {
    type: path.extname(filePath).toLowerCase().replace('.', ''),
    fileName: path.basename(filePath),
    importedAt: new Date().toISOString(),
    batchId: newId('imp'),
  })
}

/**
 * 导入前检视：CSV 直接导入返回结果；Excel 返回工作表清单（含表头检测）。
 * 单工作表 Excel 也走清单——表头行可能不在第一行，用户需要确认机会。
 */
function inspectFile(filePath) {
  const ext = path.extname(filePath).toLowerCase()
  if (ext === '.csv' || ext === '.txt') {
    const ds = importFromFile(filePath)
    return { kind: 'csv', datasets: [ds] }
  }
  if (ext === '.xlsx' || ext === '.xls') {
    return { kind: 'xlsx', filePath, fileName: path.basename(filePath), sheets: listSheets(filePath) }
  }
  throw new Error(`不支持的文件类型: ${ext}（支持 .xlsx / .xls / .csv）`)
}

/**
 * 按工作表批量导入。
 * selections: [{ name, headerRow? }] headerRow 为 0 基行号（缺省用自动检测）。
 * mode:
 *   - 'split'：每个工作表一个数据集，命名「文件名·表名」
 *   - 'merge'：合并为一个数据集，列取并集，末列自动加「来源工作表」
 * onProgress: (p) => void，进度回调（stage/pct/label），供 UI 进度条消解等待焦虑。
 * 返回新建数据集摘要列表（Promise）。
 */

/** 让主进程事件循环喘一口气：进度消息才能经 IPC 刷给渲染进程并重绘 */
const yieldUi = () => new Promise((r) => setImmediate(r))

async function importSheets(filePath, { selections, mode, onProgress = () => {} }) {
  if (!Array.isArray(selections) || !selections.length) {
    throw new Error('未选择任何工作表')
  }
  if (new Set(selections.map(sel => String(sel.name))).size !== selections.length) {
    throw new Error('同一工作表只能选择一次，请检查导入范围。')
  }
  const report = (p) => { try { onProgress(p) } catch { /* 进度回调异常不阻断导入 */ } }
  const base = path.basename(filePath, path.extname(filePath))
  const sourceMeta = {
    type: path.extname(filePath).toLowerCase().replace('.', ''),
    fileName: path.basename(filePath),
    importedAt: new Date().toISOString(),
    batchId: newId('imp'), // 本次导入会话标识：split 出的 N 个数据集共享，整批删除按它圈定
  }

  // 1. 整簿只读一次（此前每表经 parseSheetGrid 重读一遍，大文件 N 表 = N 次全量解析）
  report({ stage: 'read', pct: 2, label: '读取工作簿…' })
  await yieldUi()
  const { grids } = readWorkbookGrids(filePath)

  // 2. 逐表切片（保留原错误语义：任一表切片失败即整体中止，未落库任何数据集）
  const parsed = []
  for (let i = 0; i < selections.length; i++) {
    const sel = selections[i]
    report({
      stage: 'parse',
      current: i + 1,
      total: selections.length,
      name: String(sel.name),
      pct: 5 + Math.round(50 * (i / selections.length)),
      label: `解析「${sel.name}」${i + 1}/${selections.length}`,
    })
    await yieldUi()
    const grid = grids[String(sel.name)]
    if (!grid) throw new Error(`工作表不存在: ${sel.name}`)
    const hr = Number.isInteger(sel.headerRow) && sel.headerRow >= 0
      ? sel.headerRow
      : detectHeaderRow(grid)
    if (hr < 0) throw new Error(`工作表「${sel.name}」未检测到有效表头行，可手动指定`)
    const sliced = sliceFromHeader(grid, hr)
    if (!sliced || sliced.length < 1) throw new Error(`工作表「${sel.name}」表头行之后没有数据`)
    parsed.push({ name: String(sel.name), headerRow: hr, sliced })
  }

  if (mode === 'merge') {
    if (parsed.length === 1) mode = 'split' // 单表无合并意义，退化为 split
  }

  const pending = []
  if (mode === 'merge') {
    // 列并集（按各表表头文本去重，保持首现顺序），行按选择顺序拼接
    report({ stage: 'build', pct: 70, label: `合并 ${parsed.length} 个工作表…` })
    await yieldUi()
    const unionHeads = []
    // 各表按“原名 + 第几次出现”对齐，包括有数据的空表头。
    const positionsByName = new Map()
    const mappings = parsed.map(({ sliced }) => {
      const occurrences = new Map()
      return sliced[0].map(header => {
        const name = String(header).trim()
        const occurrence = occurrences.get(name) || 0
        occurrences.set(name, occurrence + 1)
        if (!positionsByName.has(name)) positionsByName.set(name, [])
        const positions = positionsByName.get(name)
        if (occurrence === positions.length) {
          positions.push(unionHeads.length)
          unionHeads.push(name)
        }
        return positions[occurrence]
      })
    })
    let sourceName = '来源工作表'
    for (let suffix = 2; positionsByName.has(sourceName); suffix++) sourceName = `来源工作表_${suffix}`
    unionHeads.push(sourceName)
    const totalRows = parsed.reduce((total, p) => total + p.sliced.length - 1, 1)
    assertDimensions('合并后的名单', totalRows, unionHeads.length)
    const rows2d = [unionHeads]
    for (const [sheetIndex, p] of parsed.entries()) {
      const positions = mappings[sheetIndex]
      for (const r of p.sliced.slice(1)) {
        const out = Array(unionHeads.length).fill('')
        positions.forEach((dest, i) => { out[dest] = r[i] ?? '' })
        out[out.length - 1] = p.name
        rows2d.push(out)
      }
    }
    report({ stage: 'save', pct: 92, label: '保存合并数据集…' })
    await yieldUi()
    pending.push(buildDataset(rows2d, `${base}（合并 ${parsed.length} 表）`, sourceMeta))
  } else {
    for (let i = 0; i < parsed.length; i++) {
      const p = parsed[i]
      report({
        stage: 'build',
        current: i + 1,
        total: parsed.length,
        pct: 60 + Math.round(30 * (i / parsed.length)),
        label: `生成「${base}·${p.name}」${i + 1}/${parsed.length}`,
      })
      await yieldUi()
      pending.push(buildDataset(p.sliced, `${base}·${p.name}`, sourceMeta))
    }
  }
  const list = loadAll()
  persistAll([...list, ...pending])
  report({ stage: 'done', pct: 100, label: '导入完成' })
  return pending.map(summary)
}

function summary(ds) {
  return {
    id: ds.id,
    name: ds.name,
    source: ds.source,
    rowCount: ds.rows.length,
    columnCount: ds.columns.length,
    // 已激活打印的字段数（列头「印」开关）——模板页数据集下拉据此置顶排序
    printCols: ds.columns.filter((c) => c.printOn === true).length,
    photoMatchColumn: ds.photoMatchColumn || null,
    // 打印/导出过的状态回写——数据页侧栏据此变色，用户一眼看出哪些工作簿还没打
    printCount: ds.printCount || 0,
    lastPrintedAt: ds.lastPrintedAt || '',
    lastPrintMode: ds.lastPrintMode || '',
  }
}

function listDatasets() {
  return readAll().map(summary)
}

// 批量匹配模板时只读一次名单库，不把人员记录传给模板清单。
function templateSources() {
  return new Map(readAll().map(({ id, name, columns }) => [id, { id, name, columns }]))
}

function findDs(id) {
  const ds = readAll().find((d) => d.id === id)
  // 文案面向用户：不暴露内部 id，直接给现象与出路
  if (!ds) throw new Error('所选数据集已不存在（可能已被删除），请刷新后重新选择')
  return ds
}

function getDataset(id) {
  const ds = findDs(id)
  return { ...summary(ds), columns: ds.columns, rows: ds.rows, recordIds: ds.recordIds, ...(ds.lastMerge ? { lastMerge: ds.lastMerge } : {}) }
}

function afterDeletion(datasetIds) {
  try { require('./record-designs.cjs').forget({ datasetIds }) } catch (error) { console.warn('[record-designs] cleanup deferred:', error.message) }
  try { require('./asset-maintenance.cjs').detachDeleted(new Set(datasetIds)) } catch (error) { console.warn('照片关联整理延至下次启动', error.message) }
}

function deleteDataset(id) {
  findDs(id)
  require('./operation-coordinator.cjs').assertCleanupIdle('删除名单')
  persistAll(loadAll().filter((d) => d.id !== id))
  afterDeletion([id])
  return { ok: true }
}

/**
 * 按导入会话整批删除：ids 为同批数据集 id 清单（UI 从 source.batchId 分组派生）。
 * 一次 persistAll 落盘（逐个 deleteDataset 会写 N 次）；实际删除数如实返回，
 * 已不存在的 id 不报错也不计入——部分已被删时剩余的照删，与「会话清空」语义一致。
 */
function deleteBatch(ids) {
  const want = new Set((Array.isArray(ids) ? ids : []).map(String))
  if (!want.size) throw new Error('未指定要删除的数据集')
  const list = loadAll()
  const remaining = list.filter((d) => !want.has(d.id))
  const deleted = list.length - remaining.length
  if (deleted === 0) throw new Error('所选数据集均已不存在（可能已被删除），请刷新后重试')
  require('./operation-coordinator.cjs').assertCleanupIdle('删除名单')
  persistAll(remaining)
  afterDeletion(list.filter(d => want.has(d.id)).map(d => d.id))
  return { ok: true, deleted }
}

function renameColumn(id, key, alias) {
  const aliasClean = String(alias || '').trim()
  if (!aliasClean) throw new Error('列别名不能为空')
  const list = loadAll()
  const ds = list.find((d) => d.id === id)
  if (!ds) throw new Error(`所选数据集已不存在（可能已被删除），请刷新后重新选择`)
  const col = ds.columns.find((c) => c.key === key)
  if (!col) throw new Error(`列不存在: ${key}`)
  col.alias = aliasClean
  persistAll(list)
  return { ok: true, alias: aliasClean }
}

// ---- 行级/单元格编辑（导入后用户自行修正局部问题） ----

/** 重算某列（或全部列）的类型/填充/均长统计——编辑后即时刷新，字段目录与打印校验共用同一份真相 */
function recomputeColumnStats(ds, key) {
  const targets = key ? ds.columns.filter((c) => c.key === key) : ds.columns
  for (const col of targets) {
    const values = ds.rows.map((r) => r[col.key])
    const { type, avgLen } = inferType(values)
    col.type = type
    col.avgLen = avgLen
    col.filled = values.filter((v) => !isEmpty(v)).length
  }
}

function assertRowIndex(ds, rowIndex) {
  const i = Number(rowIndex)
  if (!Number.isInteger(i) || i < 0 || i >= ds.rows.length) {
    throw new Error(`行号越界: ${rowIndex}（共 ${ds.rows.length} 行，0 基）`)
  }
  return i
}

/** 修改单元格：值一律存为字符串（与导入路径一致），编辑后重算该列统计并落盘 */
function updateCell(id, rowIndex, key, value) {
  // 编辑一格只复制所在行和列统计。保留的快照需要等完整名单原子写入成功后才能发布。
  const list = readAll().slice()
  const index = list.findIndex(d => d.id === id)
  if (index < 0) throw new Error('所选数据集已不存在（可能已被删除），请刷新后重新选择')
  const source = list[index]
  const ds = { ...source, rows: source.rows.slice(), columns: source.columns.map(c => c.key === String(key) ? { ...c } : c) }
  const i = assertRowIndex(ds, rowIndex)
  const col = ds.columns.find((c) => c.key === String(key))
  if (!col) throw new Error(`列不存在: ${key}`)
  ds.rows[i] = { ...ds.rows[i], [col.key]: String(value ?? '') }
  recomputeColumnStats(ds, col.key)
  list[index] = ds
  persistAll(list, { retainSnapshot: true })
  return {
    ok: true,
    rowIndex: i,
    key: col.key,
    value: ds.rows[i][col.key],
    column: { key: col.key, alias: col.alias, type: col.type, filled: col.filled, avgLen: col.avgLen },
  }
}

function datasetFingerprint(ds) {
  return crypto.createHash('sha256').update(JSON.stringify(ds)).digest('hex')
}

function mergeFile(options, apply = false) {
  const list = loadAll()
  const ds = list.find(item => item.id === options.datasetId)
  if (!ds) throw new Error('名单已不存在')
  const file = String(options.filePath)
  let grid
  if (/\.xlsx?$/i.test(file)) {
    const { grids } = readWorkbookGrids(file)
    if (!Object.hasOwn(grids, options.sheet)) throw new Error('请选择更新工作表')
    const raw = grids[options.sheet]
    grid = sliceFromHeader(raw, options.headerRow ?? detectHeaderRow(raw))
  } else if (/\.(csv|txt)$/i.test(file)) grid = importGrid(file)
  if (!grid?.length) throw new Error('未能读取更新表，请检查文件与表头行')
  const headers = grid[0].map(value => String(value ?? '').trim()).filter(Boolean)
  if (new Set(headers).size !== headers.length) throw new Error('更新表中存在重复表头，请先更正')
  const key = String(options.key)
  const snapshot = datasetFingerprint([ds, grid, key, options.replaceEmpty === true])
  const result = require('./dataset-merge.cjs').planMerge(ds, buildDataset(grid), key, options)
  if (!apply) return { ...result.report, snapshot }
  if (options.snapshot !== snapshot) throw new Error('名单或更新表已变化，请重新预览差异')
  if (!result.changed.length) throw new Error('没有需要更新的记录')
  ds.rows = result.rows
  ds.recordIds = result.ids
  ds.lastMerge = { at: new Date().toISOString(), ids: result.changed }
  recomputeColumnStats(ds)
  persistAll(list)
  return { datasetId: ds.id, ...result.report }
}

function previewCodes(options, persist = false) {
  const ds = findDs(String(options.datasetId))
  const target = options.targetKey ? ds.columns.find(c => c.key === options.targetKey) : null
  if (options.targetKey && !target) throw new Error('目标列不存在')
  const name = String(options.newColumn || '').trim()
  if (!target && (!name || name.length > 100)) throw new Error('请输入不超过 100 字的新列名称')
  const format = String(options.format || '')
  if (!format || format.length > 500) throw new Error('请输入不超过 500 字的编码规则')
  const start = Number(options.start), width = Number(options.width), step = Number(options.step)
  if (!Number.isSafeInteger(start) || start < 0 || !Number.isInteger(width) || width < 1 || width > 16 || !Number.isSafeInteger(step) || step < 1) throw new Error('流水号设置无效')
  const parts = format.split(/(\{[^{}]*\})/g)
  const hasSerial = parts.includes('{流水号}')
  const hasRandom = parts.some(p => p.startsWith('{随机:'))
  if (parts.some(p => /[{}]/.test(p) && !/^\{(?:流水号|日期|随机:[1-9]|随机:1[0-6]|字段:[^{}]+)\}$/.test(p))) throw new Error('规则中存在无法识别的占位符')
  const fieldKeys = parts.filter(p => p.startsWith('{字段:')).map(p => p.slice(4, -1))
  if (fieldKeys.some(key => !ds.columns.some(c => c.key === key))) throw new Error('规则中选择的字段不存在')
  const date = new Date()
  const day = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`
  const used = new Set(target ? ds.rows.map(r => String(r[target.key] ?? '')).filter(v => v.trim()) : [])
  const updates = []
  let serial = start, skipped = 0
  for (let i = 0; i < ds.rows.length; i++) {
    const row = ds.rows[i]
    if (target && !isEmpty(row[target.key])) { skipped++; continue }
    if (fieldKeys.some(key => isEmpty(row[key]))) throw new Error(`第 ${i + 1} 行的规则字段为空，请先补齐`)
    let value, tries = 0
    for (;;) {
      if (hasSerial && !Number.isSafeInteger(serial)) throw new Error('流水号超出支持范围')
      value = parts.map(p => {
        if (p === '{流水号}') return String(serial).padStart(width, '0')
        if (p === '{日期}') return day
        if (p.startsWith('{字段:')) return String(row[p.slice(4, -1)] ?? '')
        if (p.startsWith('{随机:')) return Array.from({ length: Number(p.slice(4, -1)) }, () => '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'[crypto.randomInt(36)]).join('')
        return p
      }).join('')
      if (hasSerial) serial += step
      if (!value.trim() || value.length > 1000) throw new Error(`第 ${i + 1} 行生成的编码为空或过长`)
      if (!used.has(value)) break
      if (!hasSerial && (!hasRandom || ++tries >= 10000)) throw new Error('无法生成不重复的编码，请添加流水号或增加随机字符长度')
    }
    used.add(value)
    updates.push({ rowIndex: i, value })
  }
  if (!updates.length) throw new Error('没有需要生成编码的空行')
  const token = codePreviews.save({ datasetId: ds.id, snapshot: datasetFingerprint(ds), targetKey: target?.key, name, updates }, persist)
  return { token, count: updates.length, skipped, samples: updates.slice(0, 10) }
}
function applyCodes(token) {
  const preview = codePreviews.get(String(token))
  if (!preview) throw new Error('预览已失效，请重新生成预览')
  const list = loadAll(), ds = list.find(d => d.id === preview.datasetId)
  if (!ds || datasetFingerprint(ds) !== preview.snapshot) throw new Error('数据集已发生变化，请重新生成预览')
  let key = preview.targetKey
  if (!key) {
    do { key = 'code_' + crypto.randomBytes(6).toString('hex') } while (ds.columns.some(c => c.key === key))
    ds.columns.push({ key, alias: preview.name, type: 'text', filled: 0, avgLen: 0, printOn: false })
    ds.rows.forEach(row => { row[key] = '' })
  }
  preview.updates.forEach(({ rowIndex, value }) => { ds.rows[rowIndex][key] = value })
  recomputeColumnStats(ds, key)
  persistAll(list)
  codePreviews.remove(String(token))
  return { count: preview.updates.length, key }
}

/** 追加空行（全部列为空串），返回新行号 */
function addRow(id) {
  const list = loadAll()
  const ds = list.find((d) => d.id === id)
  if (!ds) throw new Error(`所选数据集已不存在（可能已被删除），请刷新后重新选择`)
  const rec = {}
  ds.columns.forEach((c) => { rec[c.key] = '' })
  ds.rows.push(rec)
  ds.recordIds.push(newId('row'))
  recomputeColumnStats(ds)
  persistAll(list)
  return { ok: true, rowIndex: ds.rows.length - 1, rowId: ds.recordIds[ds.rows.length - 1], rowCount: ds.rows.length }
}

/** 删除行（0 基行号），删后重算全部列统计 */
function deleteRow(id, rowIndex) {
  const list = loadAll()
  const ds = list.find((d) => d.id === id)
  if (!ds) throw new Error(`所选数据集已不存在（可能已被删除），请刷新后重新选择`)
  const i = assertRowIndex(ds, rowIndex)
  const removedRowId = ds.recordIds[i]
  ds.rows.splice(i, 1)
  ds.recordIds.splice(i, 1)
  recomputeColumnStats(ds)
  persistAll(list)
  try { require('./record-designs.cjs').forget({datasetId:id,rowId:removedRowId}) } catch (error) { console.warn('[record-designs] cleanup deferred:', error.message) }
  return { ok: true, rowCount: ds.rows.length }
}

/** 列级打印开关：停用的字段不出现在模板设计页字段清单（决策权在用户，渲染不受影响——已放置字段照常出图） */
function setPhotoMatchColumn(id, key) {
  const list = loadAll()
  const ds = list.find(d => d.id === id)
  if (!ds) throw new Error('所选数据集已不存在，请刷新后重新选择')
  if (key !== null && (typeof key !== 'string' || !ds.columns.some(c => c.key === key))) throw new Error('配图列不存在')
  // One scalar is authoritative: selecting another column atomically replaces the old one.
  ds.photoMatchColumn = key
  persistAll(list)
  return { photoMatchColumn: key }
}

function setColumnPrint(id, key, on) {
  const list = loadAll()
  const ds = list.find((d) => d.id === id)
  if (!ds) throw new Error(`所选数据集已不存在（可能已被删除），请刷新后重新选择`)
  const col = ds.columns.find((c) => c.key === String(key))
  if (!col) throw new Error(`列不存在: ${key}`)
  col.printOn = Boolean(on)
  persistAll(list)
  return { ok: true, key: col.key, printOn: col.printOn }
}

/**
 * 字段目录：打印模板字段勾选清单的数据来源。
 * 建议跳过（suggestSkip）只作 UI 提示，绝不硬过滤——出口把关在打印前校验。
 * printOn 缺省视为 false：字段默认不参与打印，须用户在数据页列头显式激活。
 */
function fieldCatalog(id, includeSample = false, start) {
  const ds = findDs(id)
  const fields = ds.columns.map((col) => ({
    key: col.key,
    alias: col.alias,
    type: col.type,
    fill: `${col.filled}/${ds.rows.length}`,
    fillRate: ds.rows.length ? col.filled / ds.rows.length : 0,
    avgLen: col.avgLen,
    suggestSkip: col.type === 'boolean' || col.avgLen > 200 || col.filled === 0,
    printOn: col.printOn === true,
  }))
  if (!includeSample) return fields
  const index = ds.rows.findIndex(row => Object.values(row).some(value => String(value ?? '').trim()))
  const example = i => ({ row:ds.rows[i], index:i, id:ds.recordIds[i] })
  const result = { fields, sample: index < 0 ? null : example(index) }
  if (start !== undefined) {
    if (!Number.isSafeInteger(start) || start < 0) throw Error('排版起始行无效')
    // 400 是多联的容量上限。保留空行和原始行号，与出片顺序一致。
    result.total = ds.rows.length
    result.records = ds.rows.slice(start, start + 400).map((_, i) => example(start + i))
  }
  return result
}

/**
 * 打印/导出成功的状态回写（工作簿级）：数据页侧栏变色显示，用户对照
 * 哪些工作簿已经打过、哪些还没打。只在导出/打印成功后调用（失败不标）。
 */
function markPrinted(id, mode) {
  const list = loadAll()
  const ds = list.find((d) => d.id === String(id))
  if (!ds) throw new Error('所选数据集已不存在（可能已被删除），请刷新后重新选择')
  ds.printCount = (ds.printCount || 0) + 1
  ds.lastPrintedAt = new Date().toISOString()
  ds.lastPrintMode = ['print', 'images'].includes(mode) ? mode : 'pdf'
  persistAll(list)
  return { printCount: ds.printCount, lastPrintedAt: ds.lastPrintedAt }
}

module.exports = {
  mergeFile,
  importFromFile,
  createDemoDataset,
  inspectFile,
  importSheets,
  listDatasets,
  templateSources,
  getDataset,
  deleteDataset,
  deleteBatch,
  renameColumn,
  updateCell,
  previewCodes,
  applyCodes,
  addRow,
  deleteRow,
  setColumnPrint,
  setPhotoMatchColumn,
  markPrinted,
  fieldCatalog,
}
