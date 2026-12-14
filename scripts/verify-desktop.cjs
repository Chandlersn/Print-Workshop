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
const tasks = Object.keys(scripts).filter(name => name === 'test:e2e' || name.endsWith('-e2e'))
const results = []
for (const name of tasks) {
  const args = scripts[name].split(' ')
  if (args.shift() !== 'node' || !args[0]?.startsWith('test/') || args.length > 2)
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
