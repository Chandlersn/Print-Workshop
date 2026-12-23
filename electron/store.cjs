/**
 * 数据层：JSON 原子读写 + 存储路径守卫。
 * 原子写 = 先写临时文件再 rename，进程中途被杀也不会留半截文件。
 * 目录由主进程入口决定（开发态仓库 data/，打包后 %APPDATA%/data）。
 */
const path = require('path')
const fs = require('fs')
const { writeFileAtomic } = require('./atomic-write.cjs')
const readOnly = require('node:worker_threads').workerData?.readOnly === true

const DATA_DIR = process.env.PRINTPRESS_DATA_DIR

function filePath(name) {
  return path.join(DATA_DIR, `${name}.json`)
}

// A quarantined file means absence is not a fresh installation. Keep refusing
// reads and writes until the user restores the original or moves the evidence.
function assertNoUnrecoveredFile(name, fp) {
  if (fs.existsSync(fp) || !fs.existsSync(DATA_DIR)) return
  const prefix = `${name}.json.corrupt-`
  if (fs.readdirSync(DATA_DIR).some(entry => entry.startsWith(prefix))) {
    throw new Error(`${name}.json 损坏且尚未恢复，请先检查留存的损坏文件或恢复备份。`)
  }
}

/**
 * 把存储里的相对路径解析为数据目录内的绝对路径，**拒绝任何越界**。
 *
 * 为什么必须有：background（底图）、snapshot（快照）都来自 JSON 文件，
 * 而 JSON 是用户可触达的文件（README 鼓励备份/迁库）。少了这道校验，
 * `background: "../x"` 就能删掉数据目录外的文件、`snapshot: "../x"` 就能读出来。
 * 协议层（main.cjs 的 pp://）已做同级防护，存储层这里补齐——两处都要有。
 *
 * @param {string} rel 存储中的相对路径（如 'print-bg/xxx.png'）
 * @returns {string} 数据目录内的绝对路径
 * @throws 路径越界 / 非字符串时抛错，调用方不得吞掉
 */
function resolveInsideDataDir(rel) {
  if (typeof rel !== 'string' || !rel.trim()) {
    throw new Error(`非法的存储路径: ${String(rel)}`)
  }
  // 绝对路径直接拒绝：存储里只应出现相对路径
  if (path.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel) || rel.startsWith('\\\\')) {
    throw new Error(`存储路径必须是相对路径，收到: ${rel}`)
  }
  const base = path.resolve(DATA_DIR)
  const abs = path.resolve(base, rel)
  // path.relative 为空表示同一目录；'..' 开头或为绝对路径均表示已跳出数据目录
  const inside = path.relative(base, abs)
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) {
    throw new Error(`存储路径越界（必须位于数据目录内）: ${rel}`)
  }
  return abs
}

/**
 * 读取 JSON。
 * - 文件不存在 → null（上层按「首次运行」处理）
 * - 内容损坏 / 类型为 null → 视为损坏：先把原文件改名留存（.corrupt-<ts>），
 *   再尝试从 .bak 恢复；恢复失败才抛错。
 *   不能静默返回空数组：那会让上层下一次 persistAll 把用户数据整体覆盖掉。
 * - 期望数组但读到对象等类型错配 → 同上按损坏处理。
 */
function loadJson(name, { expect = null } = {}) {
  const fp = filePath(name)
  if (!fs.existsSync(fp)) { assertNoUnrecoveredFile(name, fp); return null }
  let raw
  try {
    raw = fs.readFileSync(fp, 'utf-8')
  } catch (err) {
    // 原来这里是 `读取失败 ${fp}: ${err.message}` —— 绝对路径 + errno 会原样出现在界面上，
    // 用户读不懂也用不上（I-48）。`读取失败` 这个词有测试与文档钉着，必须保留。
    throw new Error('读取失败：数据文件无法打开，可能被其他程序占用。')
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    // why 会拼进下面给用户看的句子，所以只留中文结论，不带引擎原文
    return recoverCorrupt(name, fp, 'JSON 解析失败', expect)
  }
  // null 是合法 JSON 但不是合法数据（一号文件就是 null 一定是坏了）
  if (parsed === null || (expect === 'array' && !Array.isArray(parsed))) {
    return recoverCorrupt(name, fp, expect === 'array' ? '内容不是数组' : '内容为 null', expect)
  }
  return parsed
}

/** 损坏兜底：留存 .corrupt-<ts> → 试 .bak → 都不行才抛错（宁可报错也不静默清空用户数据） */
function recoverCorrupt(name, fp, why, expect) {
  if (readOnly) {
    throw Object.assign(Error('数据文件需要由主进程复核'), { maintenance:{ type:'recover', name, expect } })
  }
  const ts = new Date().toISOString().replace(/[:.]/g, '-')
  const corruptPath = `${fp}.corrupt-${ts}`
  try {
    fs.renameSync(fp, corruptPath)
  } catch {
    // 连改名都失败（文件被占用等）：直接抛，别赌。
    // 文件名上文已经说了（`${name}.json`），这里不再重复绝对路径（I-48）
    throw new Error(`${name}.json 损坏且无法留存（${why}）`)
  }
  const bak = `${fp}.bak`
  if (fs.existsSync(bak)) {
    try {
      const back = JSON.parse(fs.readFileSync(bak, 'utf-8'))
      // 恢复副本须满足与主文件相同的类型约束，不能把合法 JSON 当成有效领域数据。
      if (back === null || (expect === 'array' && !Array.isArray(back))) {
        throw new Error('恢复副本类型不合法')
      }
      writeFileAtomic(fp, JSON.stringify(back, null, 2))
      console.warn(`[store] ${name}.json 损坏（${why}），已从 .bak 恢复；原文件留存为 ${path.basename(corruptPath)}`)
      return back
    } catch {
      /* .bak 也不可用，走下面的抛错 */
    }
  }
  throw new Error(
    `${name}.json 损坏（${why}），且无可用备份。原文件已留存为 ${path.basename(corruptPath)}，` +
    '请检查该文件后手动修复，或删除它让应用按空数据启动'
  )
}

/**
 * 原子写。失败时清理临时文件——否则 Windows 上被杀毒/索引器占用时，
 * 残留的 .tmp 会一直堆着（实测过 EPERM 抖动）。
 */
function saveJson(name, value, { preserveBackup = false } = {}) {
  if (readOnly) throw Error('后台核对不可修改数据文件')
  const fp = filePath(name)
  assertNoUnrecoveredFile(name, fp)
  // 目录可能不存在（首次写入/测试环境），自足建目录不依赖调用方
  fs.mkdirSync(DATA_DIR, { recursive: true })
  // 备份必须在 rename 之前做。回滚时保留事务前的备份，避免将未提交的副本写入 .bak。
  try {
    if (!preserveBackup && fs.existsSync(fp)) fs.copyFileSync(fp, `${fp}.bak`)
  } catch { /* .bak 是加分项，失败不阻断主流程 */ }
  try {
    writeFileAtomic(fp, JSON.stringify(value, null, 2))
  } catch (err) {
    // 同上：不拼绝对路径与 errno（I-48）。`写入失败` 同样被测试钉着
    const reason = err.code === 'ENOSPC' ? '磁盘空间不足，请释放空间后重试。'
      : ['EBUSY','EPERM','EACCES'].includes(err.code) ? '数据文件被占用或无写入权限，请检查后重试。'
        : '数据文件无法写入，可能是磁盘已满或没有写入权限。'
    throw new Error('写入失败：' + reason, { cause: err })
  }
  return { ok: true, path: fp }
}

module.exports = { loadJson, saveJson, resolveInsideDataDir, readOnly }
