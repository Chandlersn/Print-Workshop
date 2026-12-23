// Evaluate the composited alpha before fitting, edge feathering and bottom fade.
// These are review hints, not estimates of segmentation accuracy.
const reasons = {
  empty: '首轮未找到可用人物',
  small: '人物占比过小，可能漏抠',
  background: '人物几乎填满画面或覆盖两个上角，可能留有背景',
  soft: '半透明区域较多，请检查发丝和衣服',
  face: '人脸中心有明显缺口',
  changed: '两次抠图的主体面积差异较大'
}

function inspectMatte(image, region, faces = []) {
  const { x, y, width, height } = region || { x: 0, y: 0, width: image.width, height: image.height }
  const alpha = (px, py) => image.data[(py * image.width + px) * 4 + 3] / 255
  // Sample at most 256 x 256 points, including both upper corners. A portrait's
  // shoulders commonly touch the lower corners, so leave those out of this test.
  const w = Math.min(width, 256), h = Math.min(height, 256)
  const cornerWidth = Math.ceil(w * .12), cornerHeight = Math.ceil(h * .12)
  let total = 0, soft = 0, left = 0, right = 0
  for (let j = 0; j < h; j++) {
    const py = y + Math.floor((j + .5) * height / h)
    for (let i = 0; i < w; i++) {
      const a = alpha(x + Math.floor((i + .5) * width / w), py)
      total += a
      if (a > .12 && a < .88) soft++
      if (j < cornerHeight) {
        if (i < cornerWidth) left += a
        if (i >= w - cornerWidth) right += a
      }
    }
  }
  const area = total / (w * h), issues = []
  if (area < .03) issues.push('small')
  if (area > .93 || Math.min(left, right) > .6 * cornerWidth * cornerHeight) issues.push('background')
  if (soft > w * h * .16) issues.push('soft')
  // Reuse the face box only when alignment detected a single face. Do not
  // penalize an intentional lasso selection that excludes the face.
  if (faces.length === 1 && !region) {
    const f = faces[0]
    let sum = 0, count = 0
    for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) {
      const px = Math.floor(f.x + f.w * (.25 + (i + .5) / 16))
      const py = Math.floor(f.y + f.h * (.25 + (j + .5) / 16))
      if (px >= 0 && px < width && py >= 0 && py < height) { sum += alpha(px, py); count++ }
    }
    if (count >= 32 && sum < count * .75) issues.push('face')
  }
  return { area, issues }
}

async function smartCutout(steps, apply, region, faces) {
  async function attempt(step) {
    try {
      const image = await apply(step)
      return { image, model: step.id, ...inspectMatte(image, region, faces) }
    } catch (error) {
      // Do not turn corrupt weights or inference errors into successful jobs.
      if (error.code !== 'EMPTY_MATTE') throw error
      return { error, issues: ['empty'] }
    }
  }
  const first = await attempt(steps[0])
  let chosen = first
  if (first.issues.length) {
    const second = await attempt(steps[1])
    if (!first.image && !second.image) throw second.error
    // On ties, or if the retry introduces another defect, keep the original.
    if (!first.image || (second.image && second.issues.length < first.issues.length &&
        second.issues.every(code => first.issues.includes(code)))) chosen = second
    if (first.image && second.image && Math.abs(second.area - first.area) > .35) {
      chosen = { ...chosen, issues: [...chosen.issues, 'changed'] }
    }
  }
  return { image: chosen.image, decision: { model: chosen.model, initial: first.issues, remaining: chosen.issues } }
}

module.exports = { reasons, inspectMatte, smartCutout }
