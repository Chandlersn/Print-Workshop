'use strict'
const fs = require('fs')
const { resolveInsideDataDir, saveJson } = require('./store.cjs')
const DAY = 86400000
const HISTORY = 'asset-use-days'
const PREFS = 'asset-trash-preferences'
const MAX_ASSETS = 20000
const HASH = /^[a-f0-9]{64}$/

// Background checks are read-only. Never run the store's automatic repair in a worker.
function read(name, fallback) {
  const file = resolveInsideDataDir(name + '.json')
  const st = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!st) return fallback
  if (!st.isFile() || st.nlink !== 1) throw Error('素材使用记录异常')
  const data = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('素材使用记录无法读取')
  return data
}

function preferences() {
  const p = read(PREFS, {})
  return { enabled: p.enabled !== false, snoozeUntil: Number.isFinite(p.snoozeUntil) ? p.snoozeUntil : 0 }
}
function configure(action, now = Date.now()) {
  if (!['enable', 'disable', 'snooze'].includes(action)) throw Error('未知的提醒选项')
  const p = { enabled: action !== 'disable', snoozeUntil: action === 'snooze' ? now + 7 * DAY : 0 }
  saveJson(PREFS, p)
  return p
}
function localDay(time) {
  return Math.floor((time - new Date(time).getTimezoneOffset() * 60000) / DAY)
}
function valid(times) {
  return Array.isArray(times) && times.length && times.every((time, i) =>
    Number.isSafeInteger(time) && time > 0 && (!i || time > times[i-1]))
}

// Store only recent day samples by content hash, never names, paths or row data.
// A single batch of thousands of photos counts as one active day, not thousands.
function record(ids, now = Date.now()) {
  try {
    const hashes = new Set(ids.filter(id => typeof id === 'string' && /^asset_[a-f0-9]{64}$/.test(id)).map(id => id.slice(6)))
    if (!hashes.size || !preferences().enabled) return
    const history = read(HISTORY, {})
    const today = localDay(now)
    const update = times => {
      const recent = valid(times) ? times.filter(time => time >= now - 365 * DAY && time <= now) : []
      if (recent.length && localDay(recent.at(-1)) === today) recent.pop()
      return [...recent.slice(-6), now]
    }
    history.days = update(history.days)
    for (const hash of hashes) history[hash] = update(history[hash])
    const entries = Object.entries(history).filter(([key, times]) =>
      HASH.test(key) && valid(times) && times.at(-1) >= now - 365 * DAY)
    if (entries.length > MAX_ASSETS) entries.sort((a, b) => b[1].at(-1) - a[1].at(-1))
    saveJson(HISTORY, { days: history.days, ...Object.fromEntries(entries.slice(0, MAX_ASSETS)) })
  } catch (err) {
    // Reminder statistics must never turn a completed save or export into a failure.
    console.warn('[assets] 使用时间未记录', err.message)
  }
}

function cycle(times, now) {
  if (!valid(times)) return 0
  const days = times.filter(time => time <= now && time >= now - 365 * DAY).map(localDay)
  if (days.length < 3) return 0
  const gaps = days.slice(1).map((day, i) => day - days[i]).sort((a, b) => a - b)
  const mid = gaps.length >> 1
  return gaps.length % 2 ? gaps[mid] : (gaps[mid - 1] + gaps[mid]) / 2
}
function assess(items, history, now) {
  const general = cycle(history.days, now)
  return items.map(item => {
    if (item.invalid || !Number.isFinite(item.at) || !HASH.test(item.hash)) return { id: item.id, invalid: true }
    const times = history[item.hash]
    const personal = cycle(times, now)
    const interval = personal || general
    const lastUsedAt = valid(times) ? times.at(-1) : 0
    const days = Math.max(30, Math.min(90, Math.ceil(interval * 1.5)))
    const dueAt = Math.max(item.at, lastUsedAt) + days * DAY
    return { ...item, lastUsedAt, days, interval, basis: personal ? 'asset' : general ? 'workspace' : 'default',
      dueAt, recommended: item.expired && dueAt <= now }
  })
}
function report({ details = false } = {}, now = Date.now()) {
  const p = preferences()
  const quiet = !p.enabled || p.snoozeUntil > now
  if (quiet && !details) return { ...p, notify: false }
  const entries = require('./asset-trash.cjs').list()
  let history = {}, unavailable = false
  if (entries.length) {
    try { history = read(HISTORY, {}) } catch { unavailable = true }
  }
  const items = assess(entries, history, now)
  const review = items.filter(item => !item.invalid && (details || item.recommended))
  if (review.length) {
    try {
      const keep = require('./asset-trash.cjs').protectedHashes(review)
      for (const item of items) if (keep.has(item.hash)) {
        item.recommended = false
        item.protected = true
      }
    } catch { unavailable = true }
  }
  if (unavailable) for (const item of items) item.recommended = false
  const due = items.filter(item => item.recommended)
  return { ...p, unavailable, notify: !quiet && due.length > 0, count: due.length,
    bytes: due.reduce((sum, item) => sum + item.bytes, 0), ...(details && { items }) }
}
function checkRecommended(items, now = Date.now()) {
  if (assess(items, read(HISTORY, {}), now).some(item => !item.recommended))
    throw Error('素材使用时间已变化，请重新核对建议清理的副本')
}
module.exports = { record, configure, report, assess, checkRecommended }
