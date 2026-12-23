const assert = require('assert/strict'), fs = require('fs'), path = require('path')
const tmp = fs.mkdtempSync(path.join(__dirname, '.tmp-photo-processing-'))
process.env.PRINTPRESS_DATA_DIR = path.join(tmp, 'data')
const { normalizeRecipe, normalizeProtectPolygon, applyMatte, subjectRegion, applySubjectMatte, processPixels, orientedRgba, photoTransform } = require('../electron/photo-processing-pixels.cjs')
const { pngFromPixels } = require('../electron/psd-import.cjs')
const width = 64, height = 64, data = new Uint8ClampedArray(width * height * 4)
for (let i = 0; i < data.length; i += 4) data.set([30, 120, 210, 255], i)
const image = { width, height, data }
const polygon = [{ x: .25, y: .25 }, { x: .75, y: .25 }, { x: .75, y: .75 }, { x: .25, y: .75 }]
const cutout = { width, height, data: new Uint8ClampedArray(data) }
cutout.data[(32 * width + 32) * 4 + 3] = 128
applyMatte(cutout, new Float32Array([0]), 1, 1, polygon)
assert.equal(cutout.data[(32 * width + 32) * 4 + 3], 128, '保护区保留原图透明度')
assert.equal(cutout.data[(25 * width + 25) * 4 + 3], 255, '被模型误删的圈内主体保留')
assert.equal(cutout.data[(5 * width + 5) * 4 + 3], 0, '圈外仍由模型抠图')
for (const bad of [[], [{ x: 0, y: 0 }], [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 0, y: 1 }], [{ x: 0, y: 0 }, { x: .5, y: .5 }, { x: 1, y: 1 }], Array(513).fill({ x: .2, y: .2 })]) assert.throws(() => normalizeProtectPolygon(bad))
const inferred = { width, height, data: new Uint8ClampedArray(data) }
const region = subjectRegion(inferred, polygon), modelMask = new Float32Array(width * height).fill(1)
modelMask[32 * width + 32] = 0
applySubjectMatte(inferred, modelMask, width, height, polygon, region)
assert.equal(inferred.data[(32 * width + 32) * 4 + 3], 0, '拉索圈内仍听从模型去掉背景')
assert.equal(inferred.data[(25 * width + 25) * 4 + 3], 255, '模型识别到的主体保留')
assert.equal(inferred.data[(0 * width + 0) * 4 + 3], 0, '远离轮廓的区域不会保留为背景')
assert.ok(inferred.data[(32 * width + 14) * 4 + 3] > 0, '粗略轮廓外留出头发和衣服的识别余量')
const triangle = [{ x:.25,y:.25 }, { x:.75,y:.25 }, { x:.25,y:.75 }]
const triangleImage = { width, height, data: new Uint8ClampedArray(data) }
applySubjectMatte(triangleImage, new Float32Array(width * height).fill(1), width, height, triangle, subjectRegion(triangleImage, triangle))
assert.ok(triangleImage.data[(45 * width + 45) * 4 + 3] < inferred.data[(45 * width + 45) * 4 + 3], '相同外接范围内，拉索实际形状也会影响识别范围')
const bigFrame = { width: 200, height: 120 }
const smallBox = subjectRegion(bigFrame, [{ x:.4,y:.3 }, { x:.6,y:.3 }, { x:.6,y:.7 }, { x:.4,y:.7 }])
assert.ok(smallBox.x < 80 && smallBox.y < 36 && smallBox.x + smallBox.width > 120 && smallBox.y + smallBox.height > 84, '范围向外扩展为模型保留背景上下文')
const basic = normalizeRecipe({ width, height })
assert.deepEqual(processPixels(image, basic).data, data, '无效果的同尺寸处理不能改变像素')
assert.equal(basic.sharpen, false, '旧样板默认不增强')
const detail = new Uint8ClampedArray(data)
for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
  const i = (y * width + x) * 4
  if (x < 10) detail.set([0, 0, 0, 0], i)
  else detail.set([x < 32 ? 100 : 150, 120, 120, x === 10 ? 128 : 255], i)
}
const detailImage = { width, height, data: detail }
const sharpened = processPixels(detailImage, { ...basic, sharpen: true, sharpenStrength: 1 }).data
assert.ok(sharpened[(32 * width + 31) * 4] < 100 && sharpened[(32 * width + 32) * 4] > 150, '增强边缘对比')
assert.equal(sharpened[(32 * width + 10) * 4], 100, '透明区域不会造成黑边')
for (let i = 3; i < detail.length; i += 4) assert.equal(sharpened[i], detail[i], '增强不改变透明度')
assert.deepEqual(processPixels(detailImage, { ...basic, sharpen: true, sharpenStrength: 0 }).data, detail, '零强度不改变像素')
assert.equal(detail[(32 * width + 31) * 4], 100, '增强不修改原图')
const feathered = processPixels(image, { ...basic, edge: true, edgeWidth: .2, edgeOpacity: .5, bottom: true, bottomStart: .5, bottomOpacity: 0 })
assert.equal(feathered.data[(32 * 64 + 32) * 4 + 3], 255, '中心主体保持不透明')
assert.equal(feathered.data[(0 * 64 + 32) * 4 + 3], 128, '外缘不透明度可为 50%')
assert.equal(feathered.data[(63 * 64 + 32) * 4 + 3], 0, '底部渐隐可叠加并达到透明')
assert.equal(data[(63 * 64 + 32) * 4 + 3], 255, '不修改原像素')
const padded = processPixels({ width:64,height:32,data:data.slice(0,64*32*4) }, { ...basic, bottom:true, bottomStart:.5, bottomOpacity:0 })
assert.equal(padded.data[(47*64+32)*4+3], 0, '完整显示有上下留白时，渐隐仍到达照片可见内容的底部')
assert.equal(padded.data[(24*64+32)*4+3], 255, '留白适配后的主体上半部保持不透明')
const contour = new Uint8ClampedArray(data)
for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) if (x < 12 || x > 51 || y < 12 || y > 51) contour[(y * 64 + x) * 4 + 3] = 0
const shaped = processPixels({ width, height, data: contour }, { ...basic, edge: true, edgeTarget: 'subject', edgeWidth: .2, edgeOpacity: .5 })
assert.equal(shaped.data[(32 * 64 + 32) * 4 + 3], 255)
assert.ok(shaped.data[(32 * 64 + 12) * 4 + 3] < 140, '人物轮廓羽化根据主体边缘，而不是只看照片外框')
const oriented = orientedRgba(Buffer.from([0, 0, 255, 255, 255, 0, 0, 255]), 2, 1, 6)
assert.equal(oriented.width, 1); assert.equal(oriented.height, 2)
assert.deepEqual([...oriented.data], [255, 0, 0, 255, 0, 0, 255, 255], 'EXIF 旋转和 BGRA 颜色通道正确')
for (const invalid of [{ width: -1 }, { height: 9000 }, { fit: 'stretch' }, { scale: NaN }, { bottomStart: 1 }, { edgeTarget: 'unknown' }, { sharpenStrength: 2 }]) assert.throws(() => normalizeRecipe(invalid))
console.log('ok - 适配、透明蒙版、轮廓羽化、原件隔离和 EXIF 像素变换')
const alignRecipe = normalizeRecipe({ width: 64, height: 64, faceAlign: true, faceHeight: .3, eyeY: .32 })
const face = { x: 12, y: 10, w: 24, h: 30, eyes: [{ x: 18, y: 22 }, { x: 30, y: 22 }] }
const aligned = photoTransform(image, alignRecipe, [face])
assert.ok(Math.abs(face.h * aligned.factor - 64 * .3) < 1e-6)
assert.ok(Math.abs(22 * aligned.factor + aligned.top - 64 * .32) < 1e-6)
assert.ok(Math.abs(24 * aligned.factor + aligned.left - 32) < 1e-6)
assert.ok(photoTransform(image, alignRecipe, []).issues.includes('no-face'))
assert.ok(photoTransform(image, alignRecipe, [face, face]).issues.includes('multiple-faces'))
console.log('ok - 人物大小和眼睛高度按同一目标对齐，无人脸与多人必须标记复核')

async function verifySmartCutout() {
  const { smartCutout, inspectMatte } = require('../electron/photo-smart-cutout.cjs')
  const { smartModel, photoModel } = require('../electron/photo-models.cjs')
  const steps = smartModel.steps.map(photoModel)
  const matte = alpha => {
    const pixels = new Uint8ClampedArray(data)
    for (let i = 0; i < width * height; i++) pixels[i * 4 + 3] = alpha(i % width, Math.floor(i / width))
    return { width, height, data: pixels }
  }
  const valid = matte(x => x >= 16 && x < 48 ? 255 : 0)
  const tiny = matte((x, y) => x < 6 && y < 6 ? 255 : 0)
  const soft = matte(() => 128)
  const hole = matte((x,y) => x >= 16 && x < 48 && !(x > 15 && x < 32 && y > 11 && y < 37) ? 255 : 0)
  const empty = Object.assign(new Error('没有检测到可用的人物'), { code: 'EMPTY_MATTE' })
  function run(first, retry, faces = []) {
    return smartCutout(steps, async step => {
      const result = step === steps[0] ? first : retry
      if (result instanceof Error) throw result
      assert.ok(result, '正常照片不应启动第二款模型')
      return result
    }, null, faces)
  }
  assert.deepEqual(inspectMatte(tiny).issues, ['small'])
  assert.deepEqual(inspectMatte(soft).issues, ['soft'])
  assert.deepEqual(inspectMatte(image).issues, ['background'])
  assert.deepEqual(inspectMatte(hole, null, [face]).issues, ['face'])
  assert.deepEqual(inspectMatte(valid, { x: 0, y: 0, width, height }, [face]).issues, [])
  assert.deepEqual((await run(valid)).decision, { model: 'ppmatting-v2', initial: [], remaining: [] })
  assert.equal((await run(soft, valid)).image, valid)
  assert.deepEqual((await run(hole, valid, [face])).decision, { model: 'ppmatting-v1', initial: ['face'], remaining: [] })
  assert.deepEqual((await run(empty, valid)).decision, { model: 'ppmatting-v1', initial: ['empty'], remaining: [] })
  assert.deepEqual((await run(image, valid)).decision.remaining, ['changed'])
  assert.equal((await run(image, soft)).image, image, '重试新增风险时保留首轮')
  assert.equal((await run(soft, empty)).image, soft, '重试无人物时保留可用原结果')
  assert.deepEqual((await run(image, image)).decision, { model: 'ppmatting-v2', initial: ['background'], remaining: ['background'] })
  await assert.rejects(run(empty, empty), /没有检测到/)
  await assert.rejects(run(tiny, new Error('模型校验失败')), /校验失败/)
  await assert.rejects(run(new Error('原图解码失败'), valid), /解码失败/)
  console.log('ok - 智能抠图跳过正常照片、重试选择、面积变化提示和失败保护')
}

;(async () => {
  await verifySmartCutout()
  const store = require('../electron/store.cjs'), designs = require('../electron/designs.cjs'), processing = require('../electron/photo-processing.cjs'), photos = require('../electron/photo-library.cjs')
  const a = designs.importImageBuffer(pngFromPixels(image), 'a.png', 'managed')
  const second = new Uint8ClampedArray(data); second[0] = 70
  const b = designs.importImageBuffer(pngFromPixels({ width, height, data: second }), 'b.png', 'managed')
  store.saveJson('datasets', [{ id: 'ds_processing', name: '自动照片', photoMatchColumn: 'photo', columns: [{ key: 'photo' }], rows: [{ photo: 'a' }, { photo: 'a' }, { photo: 'b' }] }])
  store.saveJson('photo-bindings', [{ datasetId: 'ds_processing', column: 'photo', files: [{ name: 'a.png', assetId: a.id }, { name: 'b.png', assetId: b.id }] }])
  const modelCalls = []
  const modelHost = { processPhoto: async ({ model }) => { modelCalls.push(model); return pngFromPixels(image) } }
  const modelArgs = { datasetId: 'ds_processing', assetId: a.id, recipe: { ...basic, cutout: true } }
  const fastPreview = await processing.render({ ...modelArgs, model: 'fast' }, modelHost)
  const qualityPreview = await processing.render({ ...modelArgs, model: 'quality' }, modelHost)
  assert.notEqual(fastPreview.key, qualityPreview.key, '不同模型不能混用抠图缓存')
  await processing.render({ ...modelArgs, model: 'quality' }, modelHost)
  assert.deepEqual(modelCalls, ['fast', 'quality'], '相同模型重复预览复用缓存')
  await assert.rejects(processing.render({ ...modelArgs, model: 'unknown' }, modelHost), /抠图模式/)
  const { inputSize, photoModel } = require('../electron/photo-models.cjs')
  assert.deepEqual(inputSize('ppmatting-v2', { width: 370, height: 498 }), [352, 480])
  assert.deepEqual(inputSize('ppmatting-v1', { width: 900, height: 1200 }), [512, 672])
  assert.deepEqual(inputSize('ppmatting-v1', { width: 1, height: 3040 }), [32, 1024])
  assert.deepEqual(inputSize('fast', { width: 370, height: 498 }), [512, 704])
  assert.deepEqual(inputSize('quality', { width: 900, height: 1200 }), [1024, 1024])
  assert.equal(photoModel().version, 'modnet-07c308cf')
  assert.throws(() => photoModel('__proto__'), /抠图模式/)
  await assert.rejects(processing.render({ ...modelArgs, compare: 'true' }, modelHost), /开启人像/)
  await assert.rejects(processing.render({ ...modelArgs, compare: true, recipe: basic }, modelHost), /开启人像/)
  const keys = new Set([fastPreview.key, qualityPreview.key])
  const previous = processing.revision(modelArgs.datasetId)
  for (const model of ['ppmatting-v2', 'ppmatting-v1']) {
    const preview = await processing.render({ ...modelArgs, model }, modelHost)
    keys.add(preview.key)
    const metrics = { inferenceMs: 165.2, peakRss: 123456789, width: 64, height: 64 }
    const trial = await processing.render({ ...modelArgs, model, compare: true }, { processPhoto: async payload => {
      assert.equal(payload.model, model)
      assert.equal(payload.compare, true)
      return { png: pngFromPixels(image), metrics }
    } })
    assert.equal(trial.cached, false)
    assert.equal(trial.key, preview.key)
    assert.deepEqual(trial.metrics, metrics)
    const reused = await processing.render({ ...modelArgs, model }, modelHost)
    assert.equal(reused.cached, true)
    assert.equal(reused.metrics, undefined, '缓存结果不能冒充新耗时')
    const saved = processing.savePreset({ name: model, recipe: modelArgs.recipe, model })
    assert.equal(processing.listPresets().find(p => p.id === saved.id).model, model)
    processing.deletePreset(saved)
  }
  assert.equal(keys.size, 4, '四款模型按权重分别缓存')
  assert.equal(processing.revision(modelArgs.datasetId), previous, '对比不覆盖已应用样板或人员设置')
  console.log('ok - 四款模型输入尺寸、独立缓存、对比强制推理及样板复用')
  const smartArgs = { ...modelArgs, model: 'smart' }, smartCalls = []
  const smartHost = { processPhoto: async ({ asset, model }) => {
    smartCalls.push([asset.id, model])
    const smart = asset.id === a.id
      ? { model: 'ppmatting-v1', initial: ['soft'], remaining: [] }
      : { model: 'ppmatting-v2', initial: ['background'], remaining: ['background'] }
    return { png: pngFromPixels(image), analysis: { issues: [], smart } }
  } }
  await assert.rejects(processing.render({ ...smartArgs, compare: true }, smartHost), /单个抠图模型/)
  assert.match(photoModel('smart').version, /7846bea9.*24639937/)
  const smartPreview = await processing.render(smartArgs, smartHost)
  assert.ok(!keys.has(smartPreview.key), '智能判定不能复用一款固定模型的缓存')
  const smartBatch = { ...smartArgs, sampleAssetId: a.id, taskId: 'smart-apply' }
  const smartResult = await processing.apply(smartBatch, smartHost)
  assert.equal(smartResult.state.model, 'smart')
  assert.deepEqual(smartCalls, [[a.id, 'smart'], [b.id, 'smart']], '整批应用复用预览、按原图去重')
  const review = await processing.review({ datasetId: modelArgs.datasetId })
  assert.equal(review.counts.blocking, 0)
  assert.equal(review.counts.problems, 1)
  assert.equal(review.rows[0].processing.model, 'ppmatting-v1')
  assert.equal(review.rows[2].issues[0].code, 'cutout-background')
  assert.match(review.rows[2].issues[0].message, /背景/)
  await processing.apply({ ...smartBatch, taskId: 'smart-update', incremental: true }, smartHost)
  assert.equal(smartCalls.length, 2)
  const maskEdit = await processing.setSingle({ ...modelArgs, rowId: review.rows[0].rowId, model: 'fast' }, modelHost)
  assert.equal(maskEdit.entry.model, 'fast')
  const singles = await processing.review({ datasetId: modelArgs.datasetId })
  assert.equal(singles.rows[0].processing.analysis.smart, undefined)
  assert.equal(singles.rows[1].processing.model, 'ppmatting-v1', '单张改模型不能覆盖同源人员的智能结果')
  processing.clear(modelArgs.datasetId)
  console.log('ok - 智能预览与批量共用、增量、实际模型、复核和单人修改隔离')
  const oldQualityBatch = { datasetId: 'ds_processing', sampleAssetId: a.id, recipe: { ...basic, width: 65, cutout: true }, model: 'quality', taskId: 'old-quality' }
  await processing.apply(oldQualityBatch, modelHost)
  const oldStates = store.loadJson('photo-processing'); oldStates[0].modelVersion = 'birefnet-portrait-1ba1c8ff'; store.saveJson('photo-processing', oldStates)
  store.saveJson('photo-processing-cache', [])
  const callsBeforeUpgrade = modelCalls.length
  const upgraded = await processing.apply({ ...oldQualityBatch, taskId: 'upgraded-quality', incremental: true }, modelHost)
  assert.equal(modelCalls.length - callsBeforeUpgrade, 2, '精细模型更换后，增量批处理不能混用旧模型结果')
  assert.equal(upgraded.state.modelVersion, 'birefnet-lite-56000243')
  processing.clear('ds_processing')
  let calls = 0
  const host = { status: () => ({ ready: true }), processPhoto: async () => { calls++; return pngFromPixels(feathered) } }
  const args = { datasetId: 'ds_processing', sampleAssetId: a.id, recipe: { ...basic, bottom: true, sharpen: true, sharpenStrength: .8 }, taskId: 'apply-1' }
  const result = await processing.apply(args, host)
  assert.equal(result.state.recipe.sharpen, true); assert.equal(result.state.recipe.sharpenStrength, .8)
  assert.equal(result.applied, true); assert.equal(calls, 2, '共用同一照片的多条记录只处理一次')
  const ds = require('../electron/dataset.cjs').getDataset(args.datasetId)
  const prepared = photos.prepareRows(ds.id, ['photo'], ds.rows)
  assert.equal(prepared.byRecord.get(ds.rows[0]).photo, result.state.items[a.id], '打印读取同一处理结果')
  assert.equal(prepared.byRecord.get(ds.rows[1]).photo, result.state.items[a.id])
  assert.ok(require('../electron/asset-library.cjs').referencedAssetIds().has(result.state.items[a.id]), '清理素材不能删除仍在使用的处理结果')
  await processing.apply({ ...args, taskId: 'apply-2' }, host)
  assert.equal(calls, 2, '重复应用复用已有结果')
  const before = processing.revision(ds.id)
  const failed = await processing.apply({ ...args, taskId: 'failed', recipe: { ...basic, scale: .9 } }, { processPhoto: async () => { throw Error('示例失败') } })
  assert.equal(failed.applied, false); assert.equal(processing.revision(ds.id), before, '部分失败不能覆盖之前有效的样板')
  let cancelStarted = false
  const canceled = await processing.apply({ ...args, taskId: 'cancel', recipe: { ...basic, scale: .8 } }, { processPhoto: async () => { cancelStarted = true; processing.cancel({ datasetId: ds.id, taskId: 'cancel' }); return pngFromPixels(feathered) } })
  assert.ok(cancelStarted && canceled.canceled); assert.equal(processing.revision(ds.id), before, '取消不能发布半批结果')
  const c = designs.importImageBuffer(pngFromPixels({ width, height, data: contour }), 'c.png', 'managed')
  const bindings = store.loadJson('photo-bindings'); bindings[0].files[0].assetId = c.id; store.saveJson('photo-bindings', bindings)
  assert.throws(() => photos.prepareRows(ds.id, ['photo'], ds.rows), /尚未应用样板/, '照片更换后不能偷偷印原图')
  assert.equal((await photos.preflightRows(ds)).counts.broken, 2, '打印预检明确指出未处理的记录')
  processing.clear(ds.id)
  assert.equal(photos.prepareRows(ds.id, ['photo'], ds.rows).byRecord.get(ds.rows[0]).photo, c.id, '关闭自动处理恢复原照片')
  assert.ok(designs.assetBytes(a.id).buffer.equals(pngFromPixels(image)), '原件字节保持完整')
  console.log('ok - 批量去重、缓存、打印共用、失败/取消隔离、照片更换保护与原件恢复')
  bindings[0].files[0].assetId = a.id; store.saveJson('photo-bindings', bindings)
  await processing.apply({ ...args, taskId: 'restore-batch' }, host)
  const preset = processing.savePreset({ name: '人像柔边', recipe: args.recipe })
  assert.deepEqual(processing.listPresets().find(item => item.id === preset.id).recipe, normalizeRecipe(args.recipe))
  processing.savePreset({ id: preset.id, name: '更新的样板', recipe: basic })
  assert.equal(processing.listPresets().filter(item => item.id === preset.id).length, 1)
  assert.throws(() => processing.savePreset({ name: '', recipe: basic }))
  const individualHost = { processPhoto: async ({ recipe }) => pngFromPixels(processPixels(image, recipe)) }
  const rowId = ds.recordIds[0]
  const single = await processing.setSingle({ datasetId: ds.id, rowId, assetId: a.id, recipe: { ...basic, scale: .65 } }, individualHost)
  const currentDs = require('../electron/dataset.cjs').getDataset(ds.id)
  const individualRows = photos.prepareRows(ds.id, ['photo'], currentDs.rows)
  assert.equal(individualRows.byRecord.get(currentDs.rows[0]).photo, single.asset.id)
  assert.notEqual(individualRows.byRecord.get(currentDs.rows[1]).photo, single.asset.id, '共用同一原图的其他记录不能被单张编辑影响')
  const assetInfo = designs.assetInfo, checked = []
  try {
    designs.assetInfo = id => { checked.push(id); return assetInfo(id) }
    assert.equal((await photos.preflightRows(currentDs, [0, 1])).counts.matched, 2)
    assert.deepEqual(new Set(checked), new Set([a.id, single.asset.id, result.state.items[a.id]]), '预检覆盖原件、此人的修图和共用样板')
    assert.equal(checked.length, new Set(checked).size, '一次预检不重复校验相同素材')
  } finally { designs.assetInfo = assetInfo }
  assert.ok(require('../electron/asset-library.cjs').referencedAssetIds().has(single.asset.id))
  assert.ok((await processing.review({ datasetId: ds.id })).rows[0].individual)
  let protectedCalls = 0
  const lassoHost = { status: () => ({ ready: true }), processPhoto: async ({ protectPolygon }) => { protectedCalls++; const next = { width, height, data: new Uint8ClampedArray(data) }; applyMatte(next, new Float32Array([0]), 1, 1, protectPolygon); return pngFromPixels(next) } }
  const protectedRecipe = { ...basic, cutout: true }
  const protectedSingle = await processing.setSingle({ datasetId: ds.id, rowId, assetId: a.id, recipe: protectedRecipe, protectPolygon: polygon }, lassoHost)
  assert.deepEqual(processing.inspect({ datasetId: ds.id, rowId }, lassoHost).single.override.protectPolygon, polygon, '保护区按人员记录保存')
  assert.equal(processing.resolver(currentDs)(a.id, rowId), protectedSingle.asset.id)
  assert.equal(processing.resolver(currentDs)(a.id, ds.recordIds[1]), result.state.items[a.id], '共享原图的其他人员不受保护区影响')
  await processing.render({ datasetId: ds.id, assetId: a.id, recipe: protectedRecipe, protectPolygon: polygon }, lassoHost)
  assert.equal(protectedCalls, 1, '相同保护区复用缓存')
  let selectedCalls = 0
  const selectedHost = { processPhoto: async ({ subjectPolygon }) => { selectedCalls++; const next = { width, height, data: new Uint8ClampedArray(data) }; applySubjectMatte(next, modelMask, width, height, subjectPolygon, subjectRegion(next, subjectPolygon)); return pngFromPixels(next) } }
  const selectedSingle = await processing.setSingle({ datasetId: ds.id, rowId, assetId: a.id, recipe: protectedRecipe, subjectPolygon: polygon }, selectedHost)
  assert.deepEqual(selectedSingle.entry.subjectPolygon, polygon, '新拉索按人员保存为模型识别范围')
  assert.equal(selectedSingle.entry.protectPolygon, null, '新拉索不使用旧版强制保留方式')
  assert.notEqual(selectedSingle.asset.id, protectedSingle.asset.id, '新旧拉索效果与缓存隔离')
  await processing.render({ datasetId: ds.id, assetId: a.id, recipe: protectedRecipe, subjectPolygon: polygon }, selectedHost)
  assert.equal(selectedCalls, 1, '同一人物范围复用处理结果')
  await assert.rejects(processing.render({ datasetId: ds.id, assetId: a.id, recipe: protectedRecipe, subjectPolygon: polygon, protectPolygon: polygon }, selectedHost), /不能同时使用/)
  await processing.setSingle({ datasetId: ds.id, rowId, assetId: a.id, recipe: { ...basic, scale: .65 } }, individualHost)
  const partial = photos.prepareRows(ds.id, ['photo'], [currentDs.rows[1], currentDs.rows[0]], [1, 0])
  assert.equal(partial.byRecord.get(currentDs.rows[0]).photo, single.asset.id, '选择和重排输出记录后仍按稳定行标识使用单张结果')
  await processing.apply({ ...args, taskId: 'batch-preserve-single' }, host)
  assert.equal(processing.resolver(currentDs)(a.id, rowId), single.asset.id, '重新应用整批样板保留单张例外')
  processing.clearSingle({ datasetId: ds.id, rowId })
  assert.equal(processing.resolver(currentDs)(a.id, rowId), processing.current(ds.id).items[a.id])
  await assert.rejects(processing.setSingle({ datasetId: ds.id, rowId, assetId: b.id, recipe: basic }, individualHost), /更换/)
  processing.setOptions({ datasetId: ds.id, autoProcess: true })
  const beforeAutomatic = calls
  bindings[0].files[0].assetId = c.id; store.saveJson('photo-bindings', bindings)
  processing.scheduleAutomatic(host, () => {}, ds.id)
  for (let i = 0; i < 100 && !processing.current(ds.id).items[c.id]; i++) await new Promise(resolve => setTimeout(resolve, 10))
  assert.ok(processing.current(ds.id).items[c.id], '自动沿用已应用规则处理替换照片')
  assert.equal(calls - beforeAutomatic, 1, '自动处理只重新计算变化的原图')
  assert.equal(processing.resolver(require('../electron/dataset.cjs').getDataset(ds.id))(c.id), processing.current(ds.id).items[c.id])
  processing.setOptions({ datasetId: ds.id, autoProcess: false })
  processing.deletePreset({ id: preset.id })
  assert.ok(!processing.listPresets().some(item => item.id === preset.id))
  console.log('ok - 样板保存复用、单人隔离与重排输出、批量规则保留例外、自动增量处理')

  const otherPixels = new Uint8ClampedArray(96 * 80 * 4); otherPixels.fill(180)
  const differentSize = designs.importImageBuffer(pngFromPixels({ width: 96, height: 80, data: otherPixels }), 'different.png', 'managed')
  const freshId = 'ds_auto_initial'
  store.saveJson('datasets', [...store.loadJson('datasets'), { id: freshId, name: '首次自动统一', photoMatchColumn: 'photo', columns: [{ key: 'photo' }], rows: [{ photo: 'different' }, { photo: 'a' }] }])
  store.saveJson('photo-bindings', [...store.loadJson('photo-bindings'), { datasetId: freshId, column: 'photo', files: [{ name: 'a.png', assetId: a.id }, { name: 'different.png', assetId: differentSize.id }] }])
  const callsAuto = []
  const autoHost = { status: () => ({ faceReady: true }), analyzePhoto: async () => ({ faceCount: 1, faceHeight: .24, eyeY: .41 }), processPhoto: async ({ recipe }) => {
    callsAuto.push(recipe); await new Promise(resolve => setTimeout(resolve, 10))
    return pngFromPixels({ width: recipe.width, height: recipe.height, data: new Uint8ClampedArray(recipe.width * recipe.height * 4).fill(255) })
  } }
  const emitted = []
  processing.startAutomaticOnImport(freshId, { counts: { matched: 2 } }, autoHost, (_channel, value) => emitted.push(value))
  assert.throws(() => processing.resolver(require('../electron/dataset.cjs').getDataset(freshId))(a.id), /正在统一/)
  processing.scheduleAutomatic(autoHost, (_channel, value) => emitted.push(value), freshId)
  for (let i = 0; i < 100 && !processing.current(freshId); i++) await new Promise(resolve => setTimeout(resolve, 10))
  const initialState = processing.current(freshId)
  assert.ok(initialState && initialState.enabled)
  assert.equal(initialState.sampleAssetId, differentSize.id, '按名单顺序使用第一张匹配照片，不按文件顺序')
  assert.deepEqual([initialState.recipe.width, initialState.recipe.height], [96, 80])
  assert.deepEqual([initialState.recipe.faceAlign, initialState.recipe.faceHeight, initialState.recipe.eyeY], [true, .24, .41], '人物居中并沿用首张脸部大小和眼睛高度')
  assert.equal(initialState.recipe.cutout, false, '统一尺寸不会擅自抠掉背景')
  assert.equal(callsAuto.length, 2)
  for (const id of Object.values(initialState.items)) assert.deepEqual([designs.assetInfo(id).width, designs.assetInfo(id).height], [96, 80])
  assert.ok(processing.inspect(freshId, autoHost).options.autoProcess)
  assert.ok(emitted.some(value => value.bootstrap && value.phase === 'processing'))
  assert.ok(designs.assetBytes(differentSize.id).buffer.equals(pngFromPixels({ width: 96, height: 80, data: otherPixels })), '首张原图不被替换')
  processing.clear(freshId)
  assert.equal(processing.inspect(freshId, autoHost).options.autoProcess, false, '恢复原图时关闭自动沿用')
  processing.startAutomaticOnImport(freshId, { counts: { matched: 2 } }, autoHost)
  assert.equal(processing.current(freshId), null, '用户已关闭时后续导入不再自动启用')

  const failedId = 'ds_auto_failure'
  store.saveJson('datasets', [...store.loadJson('datasets'), { id: failedId, name: '失败保护', photoMatchColumn: 'photo', columns: [{ key: 'photo' }], rows: [{ photo: 'a' }] }])
  store.saveJson('photo-bindings', [...store.loadJson('photo-bindings'), { datasetId: failedId, column: 'photo', files: [{ name: 'a.png', assetId: a.id }] }])
  const brokenHost = { status: () => ({ faceReady: true }), analyzePhoto: async () => ({ faceCount: 0 }), processPhoto: async () => { throw Error('failed') } }
  processing.startAutomaticOnImport(failedId, { counts: { matched: 1 } }, brokenHost)
  processing.scheduleAutomatic(brokenHost, () => {}, failedId)
  for (let i = 0; i < 100 && processing.inspect(failedId, brokenHost).job?.phase !== 'failed'; i++) await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(processing.inspect(failedId, brokenHost).job.phase, 'failed')
  assert.throws(() => processing.resolver(require('../electron/dataset.cjs').getDataset(failedId))(a.id), /失败/)
  const noFaceHost = { status: () => ({ faceReady: true }), analyzePhoto: async () => ({ faceCount: 0 }), processPhoto: async () => pngFromPixels(image) }
  processing.setOptions({ datasetId: failedId, autoProcess: true })
  processing.scheduleAutomatic(noFaceHost, () => {}, failedId)
  for (let i = 0; i < 100 && !processing.current(failedId); i++) await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(processing.current(failedId).recipe.faceAlign, false, '首张未识别到单个人脸时只等比适配')
  assert.equal(processing.current(failedId).bootstrapReference.centered, false, '界面能提示自动居中不可用')
  processing.clear(failedId)
  assert.equal(processing.resolver(require('../electron/dataset.cjs').getDataset(failedId))(a.id), a.id)
  console.log('ok - 首次自动按名单首图统一像素、人脸居中、失败阻断与关闭保护')
})().catch(error => { console.error(error); process.exitCode = 1 })
