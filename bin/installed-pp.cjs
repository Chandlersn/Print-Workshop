#!/usr/bin/env node
// The installed CLI uses Electron's Node runtime to load modules from app.asar.
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const resources = path.resolve(__dirname, '..')
const result = spawnSync(path.resolve(resources, '..', '批印坊.exe'),
  [path.join(resources, 'app.asar', 'bin', 'pp.cjs'), ...process.argv.slice(2)], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'inherit', windowsHide: true,
  })
if (result.error) console.error(result.error.message)
process.exitCode = result.status ?? 1
