'use strict'
const { run, open, action, click, tmp, textButton, wait, evaluate } = require('./helpers/desktop-session.cjs')
const { ipcMain } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const store = require('../electron/store.cjs')
const dataset = require('../electron/dataset.cjs')
const templates = require('../electron/templates.cjs')
const projects = require('../electron/projects.cjs')
const print = require('../electron/print.cjs')
const { buildColumns } = require('../electron/keys.cjs')

const present = selector => wait('!!document.querySelector(' + JSON.stringify(selector) + ')')
const fill = (selector, value) => evaluate(`(() => {
  const el = document.querySelector(${JSON.stringify(selector)})
  el.value = ${JSON.stringify(value)}
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles:true }))
})()`)
const preview = name => wait(`document.querySelector('.preview-frame')?.contentDocument?.body?.innerText.includes('${name}')`)
const projectRow = id => '[data-task="' + id + '"]'
const add = async id => {
  await fill('[data-testid=project-template]', id)
  await action('project-add')
  await present(projectRow(id))
}

run(async () => {
  const demo = { 姓名:'样例', 奖项:'一等奖', 单位:'实验学校', 日期:'四月', 职务:'教师', 班级:'初一', 考场:'一楼', 座位号:'01' }
  const other = { 学员姓名:'复用名单', 获奖等级:'一等奖', 学校:'第二中学', 日期:'五月' }
  function roster(id, row, source) {
    return { id, name:'活动名单', source:{ type:source }, recordIds:[id + '_row'], rows:[row],
      columns:buildColumns(Object.keys(row)).map(c => ({ ...c, printOn:true, filled:1 })) }
  }
  store.saveJson('datasets', [roster('demo', demo, 'demo'), roster('other', other, 'csv')])
  const catalog = require('../electron/builtin-templates.cjs').map(t => ({ ...t, origin:'builtin', datasetId:'demo' }))
  const builtin = catalog[0]
  fs.cpSync(path.join(__dirname,'../build/seed/print-bg'), path.join(process.env.PRINTPRESS_DATA_DIR,'print-bg'), { recursive:true })
  store.saveJson('templates', catalog)
  const originalBuiltin = templates.getTemplate(builtin.id)
  const csv = path.join(tmp, '活动名单.csv')
  fs.writeFileSync(csv, '学员姓名,获奖等级,学校,日期,备注\n江海,银奖,一中,三月,未取\n晨光,金奖,二中,四月,未取\n')
  ipcMain.removeHandler('dataset:importDialog')
  ipcMain.handle('dataset:importDialog', () => ({ filePath:csv }))
  const win = await open(960)
  const headerFits = () => evaluate(`['.app-header','.app-nav'].every(selector => {
    const el = document.querySelector(selector)
    return el.scrollWidth <= el.clientWidth + 1
  })`)
  assert.ok(await headerFits(), '窄窗口下新增入口不能挤掉顶栏或主导航')
  async function capture(name) {
    if (!process.argv.includes('--capture')) return
    await require('node:timers/promises').setTimeout(200)
    fs.writeFileSync(path.join(tmp, name + '.png'), (await win.webContents.capturePage()).toPNG())
    console.log('QA', path.join(tmp, name + '.png'))
  }
  await action('header-projects')
  await wait("document.querySelectorAll('[data-scene] img').length === 5 && [...document.querySelectorAll('[data-scene] img')].every(img=>img.naturalWidth>0)")
  await click('[data-scene="' + builtin.id + '"]')
  await capture('scene')
  await action('scene-import')
  await wait(`document.querySelector('[data-testid=scene-roster] option:checked')?.textContent.includes('2 人')`)
  const id = await evaluate("document.querySelector('[data-testid=scene-roster]').value")
  await action('scene-apply')
  await present('[data-testid=enable-mapping-columns]')
  await capture('mapping')
  await action('enable-mapping-columns')
  await present('[data-testid=confirm-field-mapping]:enabled')
  await action('confirm-field-mapping')
  await wait("document.querySelector('.field-box')?.textContent.trim() === '江海'")
  assert.ok(await headerFits(), '模板操作与项目入口可在窄窗口共存')
  await fill('.name-input', '参赛证书')
  await action('save-template')
  await present('[data-testid=save-template-as]:enabled')
  const saved = templates.listTemplates().find(t => t.origin === 'user')
  assert.equal(saved.datasetId, id)
  assert.deepEqual(templates.getTemplate(builtin.id), originalBuiltin)
  const out = path.join(tmp, '证书.pdf')
  const result = await require('../electron/api.cjs').call('print:exportPdf', {
    templateId:saved.id, datasetId:id, savePath:out,
  }, { allowWrite:true, printer:require('../electron/printer.cjs') })
  assert.equal(result.pages, 2)
  assert.equal((fs.readFileSync(out,'latin1').match(/\/Type\s*\/Page\b/g)||[]).length, 2)
  const job = print.listJobs()[0]
  dataset.updateCell(id, 0, '备注', '已取')
  dataset.updateCell(id, 1, '获奖等级', '特等奖')
  assert.deepEqual(print.historyScope(job.id, true), [dataset.getDataset(id).recordIds[1]])
  const otherTemplate = templates.saveTemplate({
    name:'名签', datasetId:'other', pageSize:{ w:90,h:60 }, fields:[{ column:'学员姓名', x:38,y:48,fontSize:14 }],
  })
  await action('header-projects')
  await present('[data-testid=workspace-projects]')
  await action('workspace-projects')
  await present('[data-testid=project-new]')
  await action('project-new')
  await fill('[data-testid=project-name]', '第一届')
  await add(saved.id)
  await add(otherTemplate.id)
  await action('project-submit')
  await present('[data-testid=project-copy]')
  await wait(`document.querySelector('${projectRow(saved.id)}')?.textContent.includes('已导出 PDF')`)
  const original = projects.listProjects()[0]
  await capture('project')
  assert.deepEqual(original.tasks.map(t => t.datasetId), [id,'other'])
  assert.ok(await evaluate("document.querySelector('[data-testid=workspace]').scrollWidth <= document.querySelector('[data-testid=workspace]').clientWidth + 1"))
  await click(projectRow(saved.id) + ' button')
  await preview('江海')
  const unrelated = templates.saveTemplate({ ...templates.getTemplate(otherTemplate.id), id:'', name:'项目外名签' })
  await action('header-projects')
  await present('[data-testid=project-copy]')
  await action('project-copy')
  await fill('[data-testid=project-name]', '第二届')
  await fill('[data-replace="' + id + '"]', 'other')
  await action('project-submit')
  await wait("document.querySelector('.projects h3')?.textContent === '第二届'")
  const copy = projects.listProjects()[0]
  const target = copy.tasks[0]
  assert.equal(target.datasetId,'other')
  assert.notEqual(target.templateId,saved.id)
  assert.deepEqual(copy.tasks[1],original.tasks[1])
  assert.deepEqual(projects.listProjects()[1], original)
  await present(projectRow(target.templateId) + ' button:enabled')
  await action('project-bundle')
  await wait("document.querySelectorAll('[data-testid=bundle-part]').length === 2")
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-testid=bundle-part]')].map(t => t.dataset.template)"),
    [target.templateId,otherTemplate.id], '按项目顺序勾选同一名单的模板')
  assert.ok(await evaluate(`document.querySelector('[data-template="${unrelated.id}"] input')?.checked === false`),
    '同名单但不属于项目的模板不应默认选中')
  await action('bundle-close')
  await action('header-projects')
  await present(projectRow(target.templateId) + ' button:enabled')
  await click(projectRow(target.templateId) + ' button')
  await preview('复用名单')
  await textButton('button','更换数据集')
  await click('.modal-mask .cs-trigger')
  await wait("!!document.querySelector('.modal-mask .cs-option')")
  await evaluate("[...document.querySelectorAll('.modal-mask .cs-option')].find(b => b.textContent.includes('1 行')).click()")
  await present('[data-testid=rebind-map]:enabled')
  await action('rebind-map')
  await present('[data-testid=confirm-field-mapping]:enabled')
  await action('confirm-field-mapping')
  await preview('样例')
  assert.equal(templates.getTemplate(target.templateId).datasetId, 'other')
  assert.equal(templates.listTemplates().length, catalog.length + 5)
  await action('header-projects')
  await present('[data-testid=project-delete]')
  await action('project-delete')
  await action('project-submit')
  await wait("document.querySelector('.projects h3')?.textContent === '第一届'")
  assert.deepEqual(projects.listProjects(), [original])
  assert.equal(templates.listTemplates().length, catalog.length + 5)
  assert.equal(print.listJobs().length, 1)
  const loaded = require('node:events').once(win.webContents, 'did-finish-load')
  win.reload()
  await loaded
  await present('td.cell')
  await action('header-projects')
  await present('[data-testid=workspace-projects]')
  await action('workspace-projects')
  await present(projectRow(saved.id))
  assert.equal(await evaluate("document.querySelectorAll('[data-task]').length"),2)
  console.log('PROJECTS_E2E_OK 快速导入套版、PDF、补打、同名名单、项目复制与预览、另存、删除与重载')
})
