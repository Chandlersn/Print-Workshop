// Only these pinned local weights may be selected over IPC. Keep legacy IDs and
// cache keys stable so existing projects can reuse their processed photos.
const models = [
  { id: 'fast', name: 'MODNet', label: '快速', file: 'modnet.onnx',
    sha256: '07c308cf0fc7e6e8b2065a12ed7fc07e1de8febb7dc7839d7b7f15dd66584df9' },
  { id: 'ppmatting-v2', name: 'PP-MattingV2', label: '轻量', file: 'ppmatting_v2.onnx', paddle: true,
    sha256: '7846bea9cd2ad94a81b44deeddfa1521bbcfd15bb297c181116eecb25c6f0335' },
  { id: 'ppmatting-v1', name: 'PP-Matting', label: '标准', file: 'ppmatting_v1.onnx', paddle: true,
    sha256: '24639937f579f1cc06d3b1206c5305f8bb93db6951de30da475f880d72e0a4f4' },
  { id: 'quality', name: 'BiRefNet Lite', label: '精细', file: 'birefnet-lite.onnx',
    sha256: '5600024376f572a557870a5eb0afb1e5961636bef4e1e22132025467d0f03333' },
].map(item => ({ ...item, version: item.file.replace('.onnx', '') + '-' + item.sha256.slice(0, 8) }))

// This is a processing policy, not an extra ONNX file or a fifth comparison.
const steps = ['ppmatting-v2', 'ppmatting-v1']
const smartModel = {
  id: 'smart', name: '智能抠图', steps,
  version: 'smart-v1-' + steps.map(id => models.find(item => item.id === id).version).join('-')
}

function photoModel(id) {
  if (id === smartModel.id) return smartModel
  const model = models.find(item => item.id === (id ?? 'fast'))
  if (!model) throw new Error('抠图模式无效')
  return model
}

function inputSize(id, { width, height }) {
  if (id === 'quality') return [1024, 1024]
  const scale = Math.min(512 / Math.min(width, height), 1024 / Math.max(width, height))
  if (photoModel(id).paddle) {
    // LimitShort followed by ResizeToIntMult. Retain the worker's 1024 px
    // long-side limit for extreme crops, and allow regions smaller than 32 px.
    const size = side => Math.max(32, Math.floor(Math.round(side * Math.min(1, scale)) / 32) * 32)
    return [size(width), size(height)]
  }
  const size = side => Math.max(32, Math.round(side * scale / 32) * 32)
  return [size(width), size(height)]
}

module.exports = { models, smartModel, photoModel, inputSize }
