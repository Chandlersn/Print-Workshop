'use strict'
// Run every registered desktop test in its own process against one renderer build.
// Keep going after failures to give the release owner the full list of regressions.
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const root = path.resolve(__dirname, '..')
const { scripts } = require('../package.json')
const env = { ...process.env }
for (const name of Object.keys(env)) {
  if (/^PRINTPRESS_|^ELECTRON_RUN_AS_NODE$|^NODE_OPTIONS$/i.test(name)) delete env[name]
}
// 复用本次构建。交互套件含多个独立的 Node 命令，每条单独验参、运行和报告。
const tasks = Object.entries(scripts)
  .filter(([name]) => name === 'test:e2e' || (name.startsWith('test:') && name.endsWith('-e2e')))
  .flatMap(([name, script]) => {
    const commands = script.split(' && ')
    return commands.map((command, i) => [commands.length > 1 ? name + ' #' + (i + 1) : name, command])
  })
const results = []
for (const [name, command] of tasks) {
  const args = command.split(' ')
  if (args.shift() !== 'node' || !args[0]?.startsWith('test/') || (args.length > 2 && !(args.length === 3 && args[2] === '--compact')))
    throw Error('请检查验收脚本的启动参数 ' + name)
  const start = Date.now()
  console.log('[desktop] start', name)
  const r = spawnSync(process.execPath, args, { cwd:root, env, stdio:'inherit', windowsHide:true })
  if (r.error) console.error(r.error)
  const ok = r.status === 0
  results.push({ name, ok, ms:Date.now() - start })
  console.log('[desktop]', ok ? 'pass' : 'FAIL', name)
}
const failed = results.filter(r => !r.ok)
console.table(results)
console.log('[desktop] passed', tasks.length - failed.length, '/', tasks.length)
if (failed.length || !tasks.length) process.exitCode = 1
