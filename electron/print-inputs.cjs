'use strict'
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { loadJson } = require('./store.cjs')
const dataset = require('./dataset.cjs')
const templates = require('./templates.cjs')
const printDomain = require('./print.cjs')

function printInputFingerprint(datasetId, templateId) {
  const photos = loadJson('photo-bindings', { expect: 'array' }) || []
  const ds = dataset.getDataset(datasetId)
  // 其他任务只更新了累计打印次数时，无需中断这次出片。
  return crypto.createHash('sha256').update(JSON.stringify({
    dataset: [ds.id, ds.name, ds.columns, ds.rows, ds.recordIds, ds.photoMatchColumn],
    template: templates.getTemplate(templateId),
    photos: photos.filter(b => b.datasetId === datasetId),
    photoProcessing: require('./photo-processing.cjs').revision(datasetId),
    photoOverrides: require('./photo-overrides.cjs').revisionFor(datasetId, templateId, ds.recordIds),
    recordDesigns: require('./record-designs.cjs').revisionFor(datasetId, templateId, ds.recordIds),
  })).digest('hex')
}

// 读写都在主进程，异步预检、对话框与离屏渲染期间仍可编辑。各出口共享同一版本检查。
function printInputGuard(datasetId, templateId) {
  const paths = ['datasets', 'templates', 'photo-bindings', 'photo-processing',
    'photo-processing-singles', 'photo-overrides', 'record-designs']
    .map(name => path.join(process.env.PRINTPRESS_DATA_DIR, name + '.json'))
  const stamp = () => paths.map(file => {
    const stat = fs.statSync(file, { bigint: true, throwIfNoEntry: false })
    return stat ? [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/') : '-'
  }).join('|')
  const original = printInputFingerprint(datasetId, templateId)
  let previous = stamp()
  function checkInputs(final = false) {
    const current = stamp()
    if (final || current !== previous) {
      if (printInputFingerprint(datasetId, templateId) !== original) throw new Error('出片期间名单、模板或照片发生变化，请重新预览后出片')
      previous = current
    }
  }
  return { checkInputs, fingerprint: original }
}

async function preparePrintInputs(p, dpi) {
  const datasetId = String(p.datasetId), templateId = String(p.templateId)
  const guard = printInputGuard(datasetId, templateId)
  const checked = await printDomain.assertPhotoPreflight(datasetId, templateId, p.rows, p.preflightFingerprint)
  if (!checked.recordCount) throw new Error('名单没有可出片的记录，请先添加数据')
  guard.checkInputs()
  await printDomain.warmBatchBakes(templateId, dpi)
  guard.checkInputs()
  return guard
}

module.exports = { preparePrintInputs }
