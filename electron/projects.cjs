'use strict'
const { randomUUID } = require('node:crypto')
const { loadJson, saveJson } = require('./store.cjs')
const dataset = require('./dataset.cjs')
const templates = require('./templates.cjs')
const { normalizeTask } = require('./project-task.cjs')

// 项目只保存引用和顺序，不复制人员、照片或出片进度。模板换绑后原任务仍指向原名单。
const validId = value => typeof value === 'string' && value.trim().length > 0
const taskKey = task => JSON.stringify([task.datasetId, task.templateId])

function uniqueTasks(tasks) {
  if (!Array.isArray(tasks)) throw Error('项目任务列表无效')
  const seen = new Set(), result = []
  for (const task of tasks) {
    if (!validId(task?.datasetId) || !validId(task?.templateId)) throw Error('请为每项任务选择名单和模板')
    const key = taskKey(task)
    if (seen.has(key)) continue
    seen.add(key)
    result.push(normalizeTask(task))
  }
  return result
}

function validateProjectIndex(list) {
  const seen = new Set()
  if (!Array.isArray(list)) throw Error('项目清单格式错误')
  for (const item of list) {
    if (!validId(item?.id) || seen.has(item.id) || !validId(item.name) ||
        uniqueTasks(item.tasks).length !== item.tasks.length) throw Error('项目清单损坏，请检查备份')
    seen.add(item.id)
  }
  return list
}

function listProjects() {
  return validateProjectIndex(loadJson('projects', { expect:'array' }) || [])
}

function findProject(list, id) {
  const project = list.find(item => item.id === id)
  if (!project) throw Error('项目已不存在，请刷新后重试')
  return project
}

function projectName(name) {
  if (typeof name !== 'string' || !name.trim()) throw Error('请填写项目名称')
  return name.trim()
}

function persist(list, existing, name, tasks) {
  const now = new Date().toISOString()
  const project = {
    id: existing?.id || 'project_' + randomUUID(),
    name, tasks, createdAt:existing?.createdAt || now, updatedAt:now,
  }
  saveJson('projects', [project, ...list.filter(item => item !== existing)])
  return project
}

function sources() {
  const all = loadJson('templates', { expect:'array' }) || []
  return { rosters:dataset.templateSources(), byId:new Map(all.map(t => [t.id, t])) }
}

function saveProject(input) {
  const name = projectName(input?.name)
  const list = listProjects()
  const existing = input.id == null || input.id === '' ? null : findProject(list, input.id)
  const tasks = uniqueTasks(input.tasks)
  // 可以改名、排序或移除已失效的任务，禁止新建时把同名名单误当成原名单。
  const previous = new Map(existing?.tasks.map(t => [taskKey(t), JSON.stringify(normalizeTask(t))]))
  const added = tasks.filter(task => previous.get(taskKey(task)) !== JSON.stringify(task))
  if (added.length) {
    const { rosters, byId } = sources()
    for (const task of added) {
      const { datasetId, templateId } = task
      if (!rosters.has(datasetId) || byId.get(templateId)?.datasetId !== datasetId)
        throw Error('名单或模板已经变化，请重新选择任务')
      normalizeTask(task, rosters.get(datasetId).columns)
    }
  }
  return persist(list, existing, name, tasks)
}

function deleteProject(id) {
  const list = listProjects()
  const project = findProject(list, id)
  saveJson('projects', list.filter(item => item !== project))
  return { ok:true }
}

function copyProject({ id, name, replacements = [] }) {
  const nextName = projectName(name)
  const list = listProjects()
  const source = findProject(list, id)
  const used = new Set(source.tasks.map(task => task.datasetId))
  const targets = new Map()
  if (!Array.isArray(replacements)) throw Error('请检查替换名单')
  for (const entry of replacements) {
    if (!used.has(entry?.from) || targets.has(entry.from) || !validId(entry.to))
      throw Error('请核对原项目，每份名单只能指定一次替换')
    targets.set(entry.from, entry.to)
  }
  const { rosters, byId } = sources()
  const copies = []
  const boundTemplates = source.tasks.map(task => {
    const { datasetId, templateId } = task
    const template = byId.get(templateId)
    const target = targets.get(datasetId) || datasetId
    if (!rosters.has(target)) throw Error('名单已删除，请选择替换名单后再复制')
    if (template?.datasetId !== datasetId) throw Error('模板已删除或更换名单，请先修复原项目中的任务')
    try { normalizeTask(task, rosters.get(target).columns) }
    catch (err) { throw Error('无法复制「' + template.name + '」。' + err.message, { cause:err }) }
    if (target === datasetId) return template
    const copy = { ...template, id:undefined, datasetId:target, name:nextName + ' · ' + template.name }
    copies.push(copy)
    return copy
  })
  return templates.saveTemplateCopies(copies, () => persist(list, null, nextName,
    boundTemplates.map((template,i) => normalizeTask({ ...source.tasks[i], datasetId:template.datasetId, templateId:template.id }))))
}

module.exports = { listProjects, saveProject, deleteProject, copyProject, validateProjectIndex }
