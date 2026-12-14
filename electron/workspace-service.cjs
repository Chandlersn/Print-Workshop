'use strict'
const dataDirModule = require('./data-dir.cjs')
const snapshots = require('./workspace-backup.cjs')

// The activation target is held in the main process and can only come from a
// successful restore in this session. Never accept a renderer-supplied path.
let restored = null
async function workspace(action, ctx, signal) {
  const pick = async title => {
    const r = await ctx.dialog.openDirectory({ title, properties: ['openDirectory', 'createDirectory'] })
    return r.canceled || signal.aborted ? null : r.filePaths?.[0]
  }
  if (action === 'restore') restored = null
  const dataDir = process.env.PRINTPRESS_DATA_DIR, assetDir = process.env.PRINTPRESS_ASSET_DIR
  const canSwitch = !assetDir && process.env.PRINTPRESS_EXPLICIT_DATA_DIR !== '1'
  let last = 0, previousPhase
  const progress = (count, total, phase = 'copy') => {
    if (phase === previousPhase && count < total && Date.now() - last < 100) return
    last = Date.now()
    previousPhase = phase
    ctx.emit('workspace:progress', { count, total, phase })
  }
  if (action === 'activate') {
    if (!restored || !canSwitch) throw Error('请先恢复副本，并检查环境变量中的目录设置')
    if (dataDirModule.pendingMigration(ctx.app.userDataDir, dataDir)) throw Error('已有待完成的目录迁移，请先重启')
    await snapshots.verifyRestored(restored, signal, progress)
    if (signal.aborted) throw Error('已取消切换')
    dataDirModule.writeCustomDataDir(ctx.app.userDataDir, restored.path)
    restored = null
    return { needRestart: true }
  }
  const source = action === 'restore' ? await pick('选择包含 printpress-backup.json 的备份文件夹') : null
  if (action === 'restore' && !source) return { canceled: true }
  const destination = await pick(action === 'restore' ? '选择恢复位置（将新建独立数据目录）' : '选择备份位置（将新建独立备份目录）')
  if (!destination) return { canceled: true }
  const result = await snapshots[action]({ source, destination, dataDir, assetDir, version: ctx.app.version, signal, progress })
  if (action === 'restore') restored = result
  const { expected, ...summary } = result
  return { ...summary, canSwitch: canSwitch && action === 'restore' }
}

module.exports = { workspace }
