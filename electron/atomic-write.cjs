const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

// Windows indexers occasionally hold a replaced JSON file for a few ms.
// Only retry the atomic rename, using the same fully written, closed temp file.
// Never remove the old document or fall back to writing over it in place.
const delays = [4, 12, 24]
const sleeper = new Int32Array(new SharedArrayBuffer(4))
function replaceFile(temp, target) {
  for (let i = 0; ; i++) {
    try { return fs.renameSync(temp, target) }
    catch (err) {
      const transient = err.code === 'EBUSY' ||
        (process.platform === 'win32' && (err.code === 'EPERM' || err.code === 'EACCES'))
      if (!transient || i >= delays.length) throw err
      Atomics.wait(sleeper, 0, 0, delays[i])
    }
  }
}

function writeFileAtomic(target, bytes) {
  const temp = path.join(path.dirname(target), `.printpress-${crypto.randomUUID()}.tmp`)
  const fd = fs.openSync(temp, 'wx', 0o600)
  try {
    try { fs.writeFileSync(fd, bytes) } finally { fs.closeSync(fd) }
    replaceFile(temp, target)
  } catch (err) {
    try { fs.unlinkSync(temp) } catch { /* 保留写入或替换失败的原始错误 */ }
    throw err
  }
}

module.exports = { writeFileAtomic }
