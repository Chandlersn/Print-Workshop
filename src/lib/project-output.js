import { describeRule, modes, selectTaskRows } from '../../electron/project-task.cjs'

// Resolve just before opening a preview, including after the user confirms
// replacement of a previous manual selection. Fail before changing the UI.
export async function resolveProjectOutput(request) {
  const { datasetId, projectId, projectVersion, projectTask, projectTasks, projectIds, onlyPending } = request
  const tasks = projectTasks || [projectTask]
  if (onlyPending || tasks.some(task => task.photo)) {
    const report = await window.printpress.reviewProject(projectId)
    if (report.updatedAt !== projectVersion) throw Error('项目已变化，请重新打开核对')
    for (const task of tasks) {
      const index = report.tasks.findIndex(t => t.datasetId === datasetId && t.templateId === task.templateId)
      const latest = report.tasks[index]
      if (!latest || latest.issue || latest.photoPending) throw Error(latest?.issue || '项目照片规则或模板已变化，请返回项目核对')
      if (onlyPending) {
        const current = new Set(report.people.filter(row => row.items.some(item =>
          item.index === index && ['pending','changed'].includes(item.status))).map(row => row.rowId))
        if (current.size !== projectIds.length || projectIds.some(id => !current.has(id))) throw Error('待办人员已变化，请返回项目刷新进度')
      }
    }
  }
  const ds = await window.printpress.getDataset(datasetId)
  const output = tasks[0].output
  if (projectTasks) {
    for (const task of tasks) selectTaskRows(task, ds)
    return { ds, output, rows:null }
  }
  const rows = selectTaskRows(projectTask, ds, projectIds)
  const description = projectIds ? (onlyPending ? '仅待办' : '单人核对') : describeRule(projectTask.when)
  const label = request.projectName + ' · ' + description + (output ? ' · 计入进度 ' + modes[output.mode] : '')
  return { ds, output, rows:projectTask.when || projectIds ? rows : null, label }
}
