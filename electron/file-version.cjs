'use strict'
const fs = require('node:fs')

// 同大小的原子替换和原地写入都应使缓存失效。缺失或不可读时交给存储层判断。
function fileVersion(file) {
  try {
    const stat = fs.statSync(file, { bigint:true })
    return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
  } catch { return null }
}
module.exports = { fileVersion }
