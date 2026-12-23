/** Obtain and verify the release models without storing large weights in Git. */
const fs = require('fs'), path = require('path'), crypto = require('crypto'), https = require('https')
const { pipeline } = require('stream/promises')
const { models } = require('../electron/photo-models.cjs')
async function digest(fileName) {
  const hash = crypto.createHash('sha256')
  for await (const chunk of fs.createReadStream(fileName)) hash.update(chunk)
  return hash.digest('hex')
}
function get(address, offset, redirects = 0) {
  if (redirects > 8) return Promise.reject(new Error('模型下载重定向次数过多'))
  return new Promise((resolve, reject) => {
    const headers = { 'User-Agent': 'PrintPress-Model-Download/1.0' }
    if (offset) headers.Range = `bytes=${offset}-`
    const request = https.get(address, { headers }, response => {
      if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
        response.resume(); resolve(get(new URL(response.headers.location, address), offset, redirects + 1)); return
      }
      const resumed = offset && response.statusCode === 206 && response.headers['content-range']?.startsWith(`bytes ${offset}-`)
      if (response.statusCode !== 200 && !resumed) {
        response.resume()
        reject(Object.assign(new Error(`模型下载失败（HTTP ${response.statusCode}）`), { statusCode: response.statusCode }))
        return
      }
      resolve(response)
    })
    request.setTimeout(60000, () => request.destroy(new Error('模型下载连接超时')))
    request.on('error', reject)
  })
}
async function ensure(model) {
  const file = path.join(__dirname, '..', 'build', 'models', model.file)
  const partial = `${file}.download`
  if (fs.existsSync(file) && await digest(file) === model.sha256) { console.log(model.name, '已校验。'); return }
  if (model.id === 'fast') throw new Error('请从项目恢复 build/models/modnet.onnx')
  const url = model.paddle
    ? `https://github.com/yakhyo/ppmatting/releases/download/weights/${model.file}`
    : 'https://www.modelscope.cn/models/onnx-community/BiRefNet_lite-ONNX/resolve/master/onnx/model.onnx'
  console.log('正在下载并校验', model.name)
  // A full HTTP 200 restarts a partial download. Append only on a matching
  // Content-Range, and never promote a partial file without verifying its hash.
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const offset = fs.existsSync(partial) ? fs.statSync(partial).size : 0
      const response = await get(`${url}?fresh=${Date.now()}`, offset)
      await pipeline(response, fs.createWriteStream(partial, { flags: response.statusCode === 206 ? 'a' : 'w' }))
      break
    } catch (error) {
      if (attempt === 4) throw error
      if (error.statusCode === 416) fs.rmSync(partial, { force: true })
      console.warn(model.name, '下载中断，重试中', attempt)
    }
  }
  if (await digest(partial) !== model.sha256) {
    fs.unlinkSync(partial)
    throw new Error(model.name + ' 校验失败，请重新下载')
  }
  fs.renameSync(partial, file)
  console.log(model.name, '已下载并校验。')
}
async function main() {
  for (const model of models) await ensure(model)
}
main().catch(error => { console.error(error.message); process.exitCode = 1 })
