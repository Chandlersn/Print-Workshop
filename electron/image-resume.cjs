'use strict'
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { resolveInsideDataDir } = require('./store.cjs')
const { matchesImageName } = require('./print-image-files.cjs')
const active = new Set()
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex')

function root() {
  const dir = resolveInsideDataDir('image-resume')
  if (fs.existsSync(dir) && !fs.lstatSync(dir).isDirectory()) throw new Error('续出目录异常')
  return dir
}
function location(id) {
  if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) throw new Error('无效的续出任务')
  const file = path.join(root(), id + '.jsonl')
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error('续出记录文件异常')
  return file
}

// Include task identity and row in the checksum so a valid file digest alone
// cannot make an interrupted publish count against a different row.
function eventDigest(id, event) {
  return digest(JSON.stringify([id, ...event]))
}
function load(id) {
  const bytes = fs.readFileSync(location(id))
  // A process kill can leave an incomplete UTF-8 character in the final line.
  const end = bytes.lastIndexOf(10) + 1
  const lines = bytes.toString('utf8', 0, end).split('\n')
  lines.pop()
  const header = JSON.parse(lines.shift())
  const { config, checksum } = header
  if (config.id !== id || digest(JSON.stringify(config)) !== checksum) throw new Error('续出记录校验失败')
  if (config.eventVersion !== undefined && config.eventVersion !== 1) throw new Error('续出记录版本不支持')
  const saved = new Map()
  for (const line of lines) {
    const event = JSON.parse(line)
    if (!Array.isArray(event)) throw new Error('续出图片记录异常')
    const [index, name, size, hash] = event
    const length = name === null ? 2 : 4
    // Legacy journals have no eventVersion. When continuing them, only newly
    // appended lines carry a checksum. A new journal always requires one.
    if (config.eventVersion || event.length !== length) {
      if (event.length !== length + 1 || event[length] !== eventDigest(id, event.slice(0, length)))
        throw new Error('续出图片记录校验失败，请重新导出')
    }
    if (!Number.isInteger(index) || index < 0 || index >= config.total) throw new Error('续出图片序号异常')
    if (name === null) {
      const entry = saved.get(index)
      if (!entry || entry.confirmed) throw new Error('续出图片确认记录异常')
      entry.confirmed = true
      continue
    }
    if (typeof name !== 'string' || !name || /[\\/:\0]/.test(name) || name === '..' || name === '.' ||
        !Number.isSafeInteger(size) || size <= 0 || typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash))
      throw new Error('续出图片记录异常')
    saved.set(index, { name, size, hash, confirmed: false })
  }
  return { config, saved, end }
}

function list() {
  const dir = root()
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir).filter(file => /^[a-f0-9]{32}\.jsonl$/.test(file)).map(file => {
    const id = file.slice(0, 32)
    if (active.has(id)) return null
    try {
      const { config, saved } = load(id)
      const { createdAt, title, total, params } = config
      return { id, createdAt, title, total, count: [...saved.values()].filter(item => item.confirmed).length, directory: params.outputDir }
    } catch { return { id, title: '损坏的续出记录', invalid: true } }
  }).filter(Boolean).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
}

function discard(id) {
  if (active.has(id)) throw new Error('任务进行中')
  fs.unlinkSync(location(id))
}
async function resume(id, run) {
  if (active.has(id)) throw new Error('任务正在续出')
  const journal = load(id)
  const { params, realDir } = journal.config
  if (!fs.existsSync(params.outputDir) || fs.realpathSync(params.outputDir) !== realDir) throw new Error('原保存目录已移动，请检查磁盘或重新导出')
  active.add(id)
  try { return await run(params, journal) } finally { active.delete(id) }
}

function begin(params, title, total, fingerprint, journal) {
  const id = journal?.config.id || crypto.randomBytes(16).toString('hex')
  const file = location(id)
  if (journal) {
    if (journal.config.fingerprint !== fingerprint || journal.config.total !== total)
      throw new Error('名单、模板或照片已经变化，不能混用两次结果，请重新导出')
    if (journal.end < fs.statSync(file).size) fs.truncateSync(file, journal.end)
  } else {
    const config = { id, eventVersion: 1, createdAt: new Date().toISOString(), params, title, total, fingerprint, realDir: fs.realpathSync(params.outputDir) }
    fs.mkdirSync(root(), { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ config, checksum: digest(JSON.stringify(config)) }) + '\n', { flag: 'wx' })
  }
  active.add(id)
  const used = new Set()
  function append(event) {
    fs.appendFileSync(file, JSON.stringify([...event, eventDigest(id, event)]) + '\n')
  }
  return {
    verified(i, first, second) {
      const entry = journal?.saved.get(i)
      if (!entry || used.has(entry.name.toLowerCase())) return null
      if (!matchesImageName(entry.name, first, second, params.format))
        throw new Error('续出图片与名单记录不匹配，请重新导出')
      const target = path.join(params.outputDir, entry.name)
      const stat = fs.lstatSync(target, { throwIfNoEntry: false })
      if (!stat?.isFile() || stat.size !== entry.size || digest(fs.readFileSync(target)) !== entry.hash) return null
      used.add(entry.name.toLowerCase())
      return target
    },
    plan(i, temp, target) {
      const bytes = fs.readFileSync(temp)
      append([i, path.basename(target), bytes.length, digest(bytes)])
    },
    record(i, target) {
      append([i, null])
      if (journal) used.add(path.basename(target).toLowerCase())
    },
    close(done) {
      active.delete(id)
      if (done) discard(id)
    },
  }
}
module.exports = { list, begin, resume, discard }
