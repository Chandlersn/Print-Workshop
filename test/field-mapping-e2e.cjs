'use strict'
const { run, open, action, tab, textButton, evaluate, wait } = require('./helpers/desktop-session.cjs')
const assert = require('node:assert/strict')
const { saveJson } = require('../electron/store.cjs')
const templates = require('../electron/templates.cjs')
const datasets = require('../electron/dataset.cjs')
const { buildColumns } = require('../electron/keys.cjs')

const choose = (source, target) => evaluate(`(() => {
  const el = document.querySelector('select[data-source="${source}"]')
  el.value = ${JSON.stringify(target)}
  el.dispatchEvent(new Event('change', { bubbles: true }))
})()`)
const showMapping = () => wait('!!document.querySelector(\'dialog[open] select[data-source="姓名"]\')')
const onColumns = () => datasets.fieldCatalog('ds_target').filter(c => c.printOn).map(c => c.key)

run(async () => {
  const person = { 学员姓名: '林君', 考生姓名: '另一人', 获奖等级: '优秀奖', 所在学校: '南山中学', 日期: '12月2日', 编号: '001' }
  const example = { 姓名: '原始示例', 奖项: '示例奖', 单位: '示例单位', 日期: '示例日期' }
  const columns = (row, demo = false) => buildColumns(Object.keys(row)).map(c => ({
    ...c, printOn: demo || c.key === '日期', filled: 1,
  }))
  saveJson('datasets', [
    { id: 'ds_target', name: '报名名单', source: { type: 'csv' }, photoMatchColumn: '编号',
      columns: columns(person), rows: [person], recordIds: ['real'] },
    { id: 'ds_demo', name: '示例名单', source: { type: 'demo' },
      columns: columns(example, true), rows: [example], recordIds: ['demo'] },
  ])
  const builtin = { ...require('../electron/builtin-templates.cjs')[0],
    datasetId: 'ds_demo', background: '', origin: 'builtin' }
  saveJson('templates', [builtin])
  const original = templates.getTemplate(builtin.id)
  await open(1000)
  await wait("document.querySelector('td.cell')?.textContent.trim() === '林君'")
  await tab('模板')
  await wait("!!document.querySelector('.tpl-name')")
  await textButton('.tpl-name', builtin.name)
  await showMapping()
  const read = () => evaluate(`[...document.querySelectorAll('select[data-source]')].map(el => el.value)`)
  assert.deepEqual(await read(), ['', '获奖等级', '所在学校', '日期'], '姓名有两列，需要人工选择')
  assert.ok(await evaluate("document.querySelector('[data-testid=field-mapping]').textContent.includes('南山中学')"))
  assert.ok(await evaluate("document.querySelector('[data-testid=confirm-field-mapping]').disabled"))
  await action('cancel-field-mapping')
  await wait("document.querySelector('.field-box')?.textContent.trim() === '原始示例'")
  assert.deepEqual(onColumns(), ['日期'])
  assert.deepEqual(templates.getTemplate(builtin.id), original)

  await textButton('.tpl-name', builtin.name)
  await showMapping()
  await choose('姓名', '学员姓名')
  assert.ok(await evaluate("document.querySelector('[data-testid=confirm-field-mapping]').disabled"), '未开印时不可套用')
  await action('enable-mapping-columns')
  await wait("!!document.querySelector('[data-testid=confirm-field-mapping]:enabled')")
  assert.deepEqual(onColumns(), ['学员姓名', '获奖等级', '所在学校', '日期'])
  await action('confirm-field-mapping')
  await wait("document.querySelector('.field-box')?.textContent.trim() === '林君'")
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.field-box')].map(el => el.textContent.trim())"),
    ['林君', '优秀奖', '南山中学', '12月2日'])
  assert.equal(templates.listTemplates().length, 1, '套用不会自动保存')
  await textButton('.tpl-name', builtin.name)
  await wait("!!document.querySelector('.cd-box')")
  await textButton('.cd-btn', '取消')
  await wait("!document.querySelector('.cd-box') && document.querySelector('.field-box')?.textContent.trim() === '林君'")
  await action('save-template')
  await wait("!!document.querySelector('[data-testid=save-template-as]:enabled')")
  const saved = templates.listTemplates().find(t => t.origin === 'user')
  assert.equal(saved.datasetId, 'ds_target')
  assert.deepEqual(templates.getTemplate(saved.id).fields.map(f => f.column), onColumns())
  assert.deepEqual(templates.getTemplate(builtin.id), original)
  await action('save-preview')
  await wait("document.querySelector('.preview-frame')?.contentDocument?.body?.innerText.includes('林君')")
  assert.deepEqual(datasets.getDataset('ds_target').rows, [person])
  assert.equal(require('../electron/print.cjs').listJobs().length, 0)
  console.log('FIELD_MAPPING_E2E_OK 手选冲突、开启所选列、真实样例、未保存保护、常用副本及预览')
})
