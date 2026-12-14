/** 逐条出图。临时文件通过检查后才占用成品名，重名时绝不覆盖已有文件。 */
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { FORMATS } = require('./export-formats.cjs')

const pngHeader = Buffer.from('89504e470d0a1a0a', 'hex')
const pngEnd = Buffer.from('0000000049454e44ae426082', 'hex')

function validImage(file, result, format) {
  if (!result || path.resolve(result.path || '') !== file) return false
  const stat = fs.statSync(file, { throwIfNoEntry: false })
  if (!stat?.isFile() || stat.size < 24 || (result.bytes != null && result.bytes !== stat.size)) return false
  const fd = fs.openSync(file, 'r')
  try {
    const head = Buffer.alloc(12), tail = Buffer.alloc(12)
    if (fs.readSync(fd, head, 0, 12, 0) !== 12 || fs.readSync(fd, tail, 0, 12, stat.size - 12) !== 12) return false
    if (format === 'png') return head.subarray(0, 8).equals(pngHeader) && tail.equals(pngEnd)
    if (format === 'jpeg') return head.readUInt16BE(0) === 0xffd8 && head[2] === 0xff && tail.readUInt16BE(10) === 0xffd9
    return head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP' &&
      head.readUInt32LE(4) + 8 === stat.size
  } finally { fs.closeSync(fd) }
}

function safePart(value) {
  return String(value ?? '').trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .slice(0, 100).replace(/[\ud800-\udbff]$/, '').replace(/[. ]+$/g, '') || '空值'
}

function publishExclusive(temp, file) {
  try {
    fs.linkSync(temp, file)
  } catch (err) {
    // U 盘及部分共享盘不支持硬链接，独占复制同样不能覆盖同名成品。
    if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EINVAL'].includes(err.code)) throw err
    fs.copyFileSync(temp, file, fs.constants.COPYFILE_EXCL)
  }
}

function imageStem(first, second) {
  return `${safePart(first)}_${safePart(second)}`.replace(/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?= *\.)/i, '_$&')
}

function matchesImageName(name, first, second, format) {
  const stem = imageStem(first, second)
  const ext = '.' + FORMATS[format].exts[0]
  if (!name.startsWith(stem) || !name.endsWith(ext)) return false
  const suffix = name.slice(stem.length, -ext.length)
  return name.length >= stem.length + ext.length && (!suffix || /^ \((?:[2-9]|[1-9]\d+)\)$/.test(suffix))
}

function createImageWriter(dir, format) {
  const extension = FORMATS[format].exts[0]
  const nextSuffix = new Map(), used = new Set()
  return async (first, second, render, beforePublish) => {
    const temp = path.join(dir, `.printpress-${crypto.randomUUID()}.tmp`)
    try {
      const result = await render(temp)
      if (!validImage(temp, result, format)) throw new Error('图片未成功写入磁盘，文件缺失、格式不符或内容不完整')
      const stem = imageStem(first, second)
      const key = stem.toLowerCase()
      for (let n = nextSuffix.get(key) || 1; ; n++) {
        const name = n === 1 ? stem : `${stem} (${n})`
        const file = path.join(dir, `${name}.${extension}`)
        if (used.has(name.toLowerCase())) continue
        // Journal a verified candidate before publishing. If the process exits
        // between the two writes, resume verifies the candidate's actual bytes.
        if (beforePublish) {
          if (fs.lstatSync(file, { throwIfNoEntry: false })) continue
          beforePublish(temp, file)
        }
        try { publishExclusive(temp, file) } catch (err) {
          if (err.code === 'EEXIST') continue
          throw err
        }
        used.add(name.toLowerCase())
        nextSuffix.set(key, n + 1)
        return file
      }
    } finally {
      try { fs.unlinkSync(temp) } catch (err) {
        if (err.code !== 'ENOENT') console.warn('[print] 图片临时文件清理失败', err)
      }
    }
  }
}

module.exports = { createImageWriter, matchesImageName }
