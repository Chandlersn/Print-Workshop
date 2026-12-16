'use strict'
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { resolveInsideDataDir } = require('./store.cjs')
const digest = text => crypto.createHash('sha256').update(text).digest('hex')
const active = new Set()
const temporary = /^\.printpress-tmp-[a-z0-9]+-[a-f0-9]{8}-(?:single|merged|part\d+of\d+)\.pdf$/

function identity(dir) {
  const stat = fs.lstatSync(dir, { bigint: true, throwIfNoEntry: false })
  if (!stat) return null
  if (!stat.isDirectory()) throw Error('临时目录已变化')
  return [stat.dev, stat.ino, stat.birthtimeNs].join('/')
}

// Only revisit a folder when the user exports there again. The private
// journal contains no output paths or names. Never follow links, recurse,
// or infer ownership from a filename prefix alone.
function discard(task) {
  const { dir, journal, owner, names } = task
  const current = identity(dir)
  if (current) {
    if (owner !== current) throw Error('临时目录已替换')
    const allowed = new Set(names)
    const files = fs.readdirSync(dir)
    for (const name of files) {
      if (!(temporary.test(name) || (/^\d{3,}-.+\.pdf$/.test(name) && allowed.has(digest(name)))) ||
          !fs.lstatSync(path.join(dir, name)).isFile()) throw Error('临时目录内有未知文件')
    }
    for (const name of files) fs.unlinkSync(path.join(dir, name))
    fs.rmdirSync(dir)
  }
  if (journal) fs.unlinkSync(journal)
}

function recover(parent, root, key) {
  for (const file of fs.readdirSync(root)) {
    if (!file.startsWith(key + '-') || !/^[a-f0-9]{64}-[a-zA-Z0-9]{6}\.json$/.test(file)) continue
    const journal = path.join(root, file)
    if (active.has(journal)) continue
    try {
      const stat = fs.lstatSync(journal)
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1048576) continue
      const { pid, owner, names } = JSON.parse(fs.readFileSync(journal, 'utf8'))
      if (!Number.isSafeInteger(pid) || pid <= 0 || !Array.isArray(names)) continue
      if (pid !== process.pid) {
        try { process.kill(pid, 0); continue } catch (err) { if (err.code !== 'ESRCH') continue }
      }
      const dir = path.join(parent, '.printpress-groups-' + file.slice(-11, -5))
      discard({ dir, journal, owner, names })
    } catch { /* Unknown or busy files stay put. */ }
  }
}

function begin(parent, outputs = []) {
  const folder = fs.realpathSync(parent)
  const root = resolveInsideDataDir('pdf-staging')
  const key = digest(folder)
  let ready = false
  try {
    fs.mkdirSync(root, { recursive: true })
    identity(root)
    recover(folder, root, key)
    ready = true
  } catch { /* Read-only storage must not prevent export. */ }
  const dir = fs.mkdtempSync(path.join(folder, '.printpress-groups-'))
  const task = { dir, owner: identity(dir), names: outputs.map(digest) }
  if (ready) {
    const journal = path.join(root, key + '-' + dir.slice(-6) + '.json')
    try {
      fs.writeFileSync(journal, JSON.stringify({ pid: process.pid, owner: task.owner, names: task.names }), { flag: 'wx' })
      task.journal = journal
      active.add(journal)
    } catch { /* Still clean up synchronously at the end of this task. */ }
  }
  return task
}

function finish(task) {
  active.delete(task.journal)
  try { discard(task) }
  catch { return '临时目录未能清理：' + task.dir }
}

module.exports = { begin, finish }
