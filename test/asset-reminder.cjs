'use strict'
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { rmDeep } = require('./helpers/rm.cjs')
const tmp = fs.mkdtempSync(path.join(__dirname, '.tmp-asset-reminder-'))
process.env.PRINTPRESS_DATA_DIR = tmp
delete process.env.PRINTPRESS_ASSET_DIR
const reminders = require('../electron/asset-reminder.cjs')
const store = require('../electron/store.cjs')
const api = require('../electron/api.cjs')
const trash = require('../electron/asset-trash.cjs')
const DAY = 86400000
const now = Date.now()
const ago = days => now - days * DAY
async function main() {
  const ctx = { allowWrite: true }
  const asset = api.call('asset:importBytes', {
    name: '不应收集姓名.png', base64: fs.readFileSync(path.join(__dirname, 'fixtures/tiny.png')).toString('base64'),
  }, ctx)
  const hash = asset.assetId.slice(6)
  const history = () => store.loadJson('asset-use-days')
  assert.equal(history()[hash].length, 1)
  assert.ok(!JSON.stringify(history()).includes('不应收集姓名'))
  assert.equal(reminders.report().enabled, true)
  assert.equal(reminders.report().notify, false)
  const item = { hash, at: ago(35), expired: true }
  const estimate = (times, days) => reminders.assess([item], { [hash]:times, days }, now)[0]
  assert.equal(estimate([]).days, 30)
  assert.equal(estimate([]).recommended, true)
  assert.equal(estimate([ago(19)]).recommended, false, '相同内容重新使用后重新计算')
  assert.equal(estimate([ago(100),ago(65),ago(40)]).days, 45)
  assert.equal(estimate([ago(100),ago(65),ago(40)]).recommended, false, '长周期素材获得额外保留时间')
  assert.equal(estimate([ago(280),ago(180),ago(80)]).days, 90)
  assert.equal(estimate([], [ago(110),ago(80),ago(50)]).basis, 'workspace')
  assert.equal(estimate([ago(44),ago(42),ago(41)], [ago(110),ago(80),ago(50)]).days, 30)
  assert.equal(estimate([ago(360),ago(90),ago(73),ago(57),ago(40)]).days, 30, '单次极端间隔不主导结果')
  assert.equal(estimate([ago(520),ago(490),ago(460)]).basis, 'default')
  assert.throws(() => reminders.checkRecommended([item], now), /变化/)
  store.saveJson('asset-use-days', {})
  for (let d = 20; d >= 1; d--) reminders.record([asset.assetId,asset.assetId],ago(d))
  reminders.record([asset.assetId],ago(1)+1)
  assert.equal(history()[hash].length,7)
  assert.equal(history().days.length,7)
  assert.equal(reminders.configure('snooze',now).snoozeUntil, now+7*DAY)
  const before = history()
  api.call('asset:configureTrashReminder',{ action:'disable' },ctx)
  api.call('asset:recordUse',{ id:asset.assetId },ctx)
  assert.deepEqual(history(),before)
  assert.equal((await api.call('asset:trashReminder',{},ctx)).enabled,false)
  api.call('asset:configureTrashReminder',{ action:'enable' },ctx)
  assert.equal((await api.call('asset:trashReminder',{},ctx)).snoozeUntil,0)
  assert.throws(() => reminders.configure('delete'), /未知/)
  assert.deepEqual(trash.list(),[])
  console.log('PASS 智能回收站提醒、周期上下限、重复使用、历史裁剪、暂停和关闭')
}
main().catch(err => { console.error(err); process.exitCode = 1 }).finally(() => rmDeep(tmp))
