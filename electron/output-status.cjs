'use strict'

// 历史按时间倒序。摘要不包含文件路径、姓名、选行数组或归档内容。
// 删除历史不会回退工作簿的全量计数，部分任务仅在历史中可查。
function summarizeOutputs(jobs) {
  const result = new Map()
  const bundles = new Set()
  for (const job of jobs) {
    if (!job?.datasetId || job.trial) continue
    const interrupted = job.mode === 'images' && job.status !== 'ok' && job.completedCount > 0
    if (!interrupted && (job.status !== 'ok' || !(job.recordCount > 0))) continue
    if (job.bundle?.id) {
      const key = job.datasetId + '/' + job.bundle.id
      if (bundles.has(key)) continue
      bundles.add(key)
    }
    const partial = job.bundle ? job.bundle.covered < job.totalRows : !!job.partial
    const count = job.bundle?.covered ?? job.recordCount
    if (!result.has(job.datasetId)) {
      result.set(job.datasetId, {
        datasetId:job.datasetId, partialTimes:0, partialRows:0, times:0, pages:0,
        latest:{ mode:job.mode, at:job.createdAt, partial, count, total:job.totalRows,
          pending:interrupted ? job.completedCount : 0 },
      })
    }
    if (interrupted) continue
    const summary = result.get(job.datasetId)
    if (partial) {
      summary.partialTimes++
      summary.partialRows += count
    } else {
      summary.times++
      summary.pages += job.bundle?.copies ?? count
    }
  }
  return result
}

const labels = { pdf:'已导出 PDF', images:'已导出图片', print:'已提交打印' }

function describeOutput(ds, summary) {
  const saved = ds.printCount > 0
  const fullCount = Math.max(Number(ds.printCount) || 0, summary?.times || 0)
  const latest = summary?.latest
  // 历史可能已清理，也可能仅剩更早的部分记录。
  const recent = saved && (!latest || ds.lastPrintedAt > latest.at)
    ? { mode:ds.lastPrintMode, at:ds.lastPrintedAt }
    : latest
  if (!recent) return { label:'', text:'暂无出片记录', fullCount:0 }
  const when = typeof recent.at === 'string' ? recent.at.slice(0, 10) : ''
  const mode = labels[recent.mode] || '已出片'
  const label = recent.pending ? '待核实' : recent.partial ? '部分出片' : mode
  const detail = recent.pending ? `图片中断，已保存 ${recent.pending} 张，待核实`
    : recent.partial ? `${mode}（部分 ${recent.count} / ${recent.total} 人）` : mode
  return { label, fullCount, attention:Boolean(recent.pending || recent.partial),
    text:[detail, when, fullCount ? `累计全量出片 ${fullCount} 次` : '尚无全量记录'].filter(Boolean).join(' · ') }
}

module.exports = { summarizeOutputs, describeOutput }
