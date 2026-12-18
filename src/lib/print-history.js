import { computed, ref, shallowRef, watch } from 'vue'
import { toUserMessage } from '../../electron/user-error.cjs'

export function usePrintHistory(say, fmtTime) {
  const jobs = shallowRef([])
  const selectedJobIds = ref(new Set())
  const historyDeleting = ref(false)
  const historyLoading = ref(false)
  const pendingDelete = shallowRef(null)
  const allHistorySelected = computed(() => jobs.value.length > 0 && jobs.value.every(job => selectedJobIds.value.has(job.id)))
  let revision = 0

  async function refreshJobs() {
    const token = ++revision
    historyLoading.value = true
    try {
      const result = await window.printpress.listJobs({ compact:true })
      if (token === revision) jobs.value = result
    } catch (err) {
      if (token === revision) throw err
    } finally {
      if (token === revision) historyLoading.value = false
    }
  }

  watch(jobs, items => {
    if (!selectedJobIds.value.size) return
    const valid = new Set(items.map(job => job.id))
    for (const id of selectedJobIds.value) if (!valid.has(id)) selectedJobIds.value.delete(id)
  })

  function toggleHistoryJob(id, event) {
    if (event.target.checked) selectedJobIds.value.add(id)
    else selectedJobIds.value.delete(id)
  }
  function toggleAllHistory(event) {
    selectedJobIds.value = new Set(event.target.checked ? jobs.value.map(job => job.id) : [])
  }

  function requestDeleteJobs(targets) {
    if (!targets.length || historyDeleting.value) return
    const first = targets[0]
    const question = targets.length === 1
      ? `删除打印任务「${first.templateName} × ${first.recordCount} 份（${fmtTime(first.createdAt)}）」？`
      : `确定删除选中的 ${targets.length} 条打印历史记录吗？`
    const message = question + '\n归档快照及归档照片副本将一并删除，且无法恢复。已导出的 PDF/PNG、照片库原件和名单打印状态会保留。'
    pendingDelete.value = { jobs:targets, message }
  }
  function deleteJob(job) { requestDeleteJobs([job]) }
  function deleteSelectedJobs() { requestDeleteJobs(jobs.value.filter(job => selectedJobIds.value.has(job.id))) }

  async function confirmDelete() {
    const request = pendingDelete.value
    if (!request || historyDeleting.value) return
    pendingDelete.value = null
    historyDeleting.value = true
    try {
      const ids = request.jobs.map(job => job.id)
      const { deleted, failed, backupUpdated } = await window.printpress.deleteJobs(ids)
      const warnings = []
      const result = failed.length
        ? `已删除 ${deleted} 条，失败 ${failed.length} 条。${toUserMessage(failed[0].reason)}`
        : `已删除 ${deleted} 条打印历史记录及对应归档件。`
      if (!backupUpdated) warnings.push('历史恢复副本更新失败。')
      try { await refreshJobs() }
      catch (err) {
        const removed = new Set(ids)
        for (const item of failed) removed.delete(item.id)
        jobs.value = jobs.value.filter(job => !removed.has(job.id))
        warnings.push('刷新历史记录失败。' + toUserMessage(err))
      }
      say([result, ...warnings].join(' '), failed.length > 0 || warnings.length > 0)
    } catch (err) { say('删除打印记录失败。' + toUserMessage(err), true) }
    finally { historyDeleting.value = false }
  }

  return { jobs, refreshJobs, historyLoading, selectedJobIds, allHistorySelected, historyDeleting,
    pendingDelete, toggleHistoryJob, toggleAllHistory, deleteJob, deleteSelectedJobs, confirmDelete }
}
