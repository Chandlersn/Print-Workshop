/** Pure editing operations. Inputs are untouched; geometry remains in absolute mm. */
const { normalizeDesign, LIMITS } = require('./design-layout.cjs')

function groupForLayer(doc, layerId) {
  return (doc.groups || []).find(group => group.layerIds.includes(layerId)) || null
}
function selectionIds(doc, ids, { expandGroups = true } = {}) {
  const selected = new Set(Array.isArray(ids) ? ids : [])
  if (expandGroups) {
    for (const group of doc.groups || []) if (group.layerIds.some(id => selected.has(id))) {
      for (const id of group.layerIds) selected.add(id)
    }
  }
  return doc.layers.filter(layer => selected.has(layer.id)).map(layer => layer.id)
}
function expandSelection(doc, ids) { return selectionIds(doc, ids) }
function editableSelection(doc, ids) {
  const selected = new Set(expandSelection(doc, ids))
  const locked = new Set(doc.layers.filter(layer => layer.locked).map(layer => layer.id))
  for (const group of doc.groups || []) if (group.layerIds.some(id => locked.has(id))) {
    for (const id of group.layerIds) locked.add(id)
  }
  return doc.layers.filter(layer => selected.has(layer.id) && !locked.has(layer.id)).map(layer => layer.id)
}
function selectLayer(doc, currentIds, layerId, { toggle = false } = {}) {
  const unit = expandSelection(doc, [layerId])
  if (!toggle) return unit
  const selected = new Set(expandSelection(doc, currentIds))
  const remove = unit.every(id => selected.has(id))
  for (const id of unit) remove ? selected.delete(id) : selected.add(id)
  return selectionIds(doc, [...selected])
}
function createGroup(input, ids, { id, name = '图层组' } = {}) {
  const doc = normalizeDesign(input)
  const selectedIds = expandSelection(doc, ids)
  if (selectedIds.length < 2) throw new Error('请至少选择两个图层后创建组')
  if (editableSelection(doc, ids).length !== selectedIds.length) throw new Error('所选图层组包含锁定图层，请先解锁再分组')
  const selected = new Set(selectedIds)
  const chosen = doc.layers.filter(layer => selected.has(layer.id))
  // Place the contiguous block at the topmost selected layer's former position.
  // Selected and unselected layers each retain their previous relative ordering.
  let insertion = 0
  let unselected = 0
  for (const layer of doc.layers) {
    if (selected.has(layer.id)) insertion = unselected
    else unselected++
  }
  const rest = doc.layers.filter(layer => !selected.has(layer.id))
  doc.layers = [...rest.slice(0, insertion), ...chosen, ...rest.slice(insertion)]
  doc.groups = doc.groups.filter(group => !group.layerIds.some(layerId => selected.has(layerId)))
  doc.groups.push({ id, name, layerIds: selectedIds })
  return normalizeDesign(doc)
}
function ungroupSelection(input, ids) {
  const doc = normalizeDesign(input)
  const selected = new Set(selectionIds(doc, ids))
  doc.groups = doc.groups.filter(group => !group.layerIds.some(id => selected.has(id)))
  return normalizeDesign(doc)
}
function duplicateSelection(input, ids, { makeId, dx = 3, dy = 3, expandGroups = true } = {}) {
  const doc = normalizeDesign(input)
  const selectedIds = selectionIds(doc, ids, { expandGroups })
  if (!selectedIds.length) return { design: doc, selectedIds: [] }
  if (typeof makeId !== 'function') throw new Error('复制图层需要新的标识生成函数')
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) throw new Error('复制偏移必须为有效数值')
  const chosen = doc.layers.filter(layer => selectedIds.includes(layer.id))
  const copy = copyFactory(doc, chosen, makeId)
  const copies = copy()
  for (const layer of copies) {
    layer.x = roundGeometry(layer.x + dx)
    layer.y = roundGeometry(layer.y + dy)
  }
  return { design: normalizeDesign(doc), selectedIds: copies.map(layer => layer.id) }
}

// 整个阵列共用一次标识检查和一次最终校验。每格独立重建组和变量照片的样图关联。
function copyFactory(doc, chosen, makeId) {
  const selected = new Set(chosen.map(layer => layer.id))
  const groups = doc.groups.filter(group => group.layerIds.every(id => selected.has(id)))
  const allIds = new Set([...doc.layers.map(layer => layer.id), ...doc.groups.map(group => group.id)])
  function fresh(kind) {
    const id = makeId(kind)
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(id) || allIds.has(id)) throw new Error('复制时产生了无效或重复的标识')
    allIds.add(id)
    return id
  }
  return () => {
    const newIds = new Map(chosen.map(layer => [layer.id, fresh('layer')]))
    const copies = chosen.map(layer => {
      const copy = { ...layer, id: newIds.get(layer.id), name: `${layer.name.slice(0, 117)} 副本`, locked: false }
      if (newIds.has(copy.referenceFor)) copy.referenceFor = newIds.get(copy.referenceFor)
      return copy
    })
    doc.layers.push(...copies)
    for (const group of groups) doc.groups.push({
      ...group, id: fresh('group'), name: `${group.name.slice(0, 117)} 副本`, layerIds: group.layerIds.map(id => newIds.get(id)),
    })
    return copies
  }
}
function removeSelection(input, ids, { expandGroups = true } = {}) {
  const doc = normalizeDesign(input)
  const before = selectionIds(doc, ids, { expandGroups })
  const allowed = new Set(editableSelection(doc, ids))
  const removed = new Set(before.filter(id => allowed.has(id)))
  doc.layers = doc.layers.filter(layer => !removed.has(layer.id))
  // Explicit member deletion leaves the remaining layers grouped until only one remains.
  doc.groups = doc.groups.map(group => ({ ...group, layerIds: group.layerIds.filter(id => !removed.has(id)) })).filter(group => group.layerIds.length >= 2)
  return { design: normalizeDesign(doc), selectedIds: before.filter(id => !removed.has(id)) }
}
/** Place a selection above/below a target without splitting a group. */
function moveSelection(input, ids, targetId, placement) {
  const doc = normalizeDesign(input)
  if (!['above', 'below'].includes(placement)) throw new Error('图层放置位置无效')
  const selected = new Set(selectionIds(doc, ids, { expandGroups: false }))
  const target = doc.layers.find(layer => layer.id === targetId)
  if (!selected.size || !target || selected.has(targetId)) return doc
  const allowed = new Set(editableSelection(doc, [...selected]))
  if ([...selected].some(id => !allowed.has(id))) return doc
  const partial = doc.groups.filter(group => group.layerIds.some(id => selected.has(id)) && !group.layerIds.every(id => selected.has(id)))
  let targetIds = groupForLayer(doc, targetId)?.layerIds || [targetId]
  if (partial.length) {
    const group = partial[0]
    if (partial.length !== 1 || ![...selected].every(id => group.layerIds.includes(id)) || !group.layerIds.includes(targetId)) {
      throw new Error('组内成员只能在本组内排序；移动整组请拖动组名。')
    }
    targetIds = [targetId]
  }
  const moved = doc.layers.filter(layer => selected.has(layer.id))
  const rest = doc.layers.filter(layer => !selected.has(layer.id))
  const anchors = rest.map((layer, index) => targetIds.includes(layer.id) ? index : -1).filter(index => index >= 0)
  if (!anchors.length) return doc
  const at = placement === 'above' ? anchors.at(-1) + 1 : anchors[0]
  doc.layers = [...rest.slice(0, at), ...moved, ...rest.slice(at)]
  return normalizeDesign(doc)
}

function reorderSelection(input, ids, direction) {
  const doc = normalizeDesign(input)
  if (!['up', 'down', 'top', 'bottom'].includes(direction)) throw new Error('图层排序方向无效')
  const selected = new Set(editableSelection(doc, ids))
  const units = []
  for (let i = 0; i < doc.layers.length;) {
    const group = groupForLayer(doc, doc.layers[i].id)
    const count = group ? group.layerIds.length : 1
    units.push(doc.layers.slice(i, i + count))
    i += count
  }
  const chosen = unit => unit.every(layer => selected.has(layer.id))
  let reordered
  if (direction === 'top' || direction === 'bottom') {
    const moved = units.filter(chosen), rest = units.filter(unit => !chosen(unit))
    reordered = direction === 'top' ? [...rest, ...moved] : [...moved, ...rest]
  } else {
    reordered = [...units]
    if (direction === 'up') {
      for (let i = reordered.length - 2; i >= 0; i--) if (chosen(reordered[i]) && !chosen(reordered[i + 1])) [reordered[i], reordered[i + 1]] = [reordered[i + 1], reordered[i]]
    } else {
      for (let i = 1; i < reordered.length; i++) if (chosen(reordered[i]) && !chosen(reordered[i - 1])) [reordered[i], reordered[i - 1]] = [reordered[i - 1], reordered[i]]
    }
  }
  doc.layers = reordered.flat()
  return normalizeDesign(doc)
}

const STYLE_KEYS = Object.freeze({
  image: ['opacity', 'blend', 'stroke', 'strokeWidth', 'shadow', 'adjust'],
  text: ['opacity', 'blend', 'fontFamily', 'fontSize', 'bold', 'color', 'align', 'lineHeight', 'letterSpacing'],
  shape: ['opacity', 'blend', 'fill', 'stroke', 'strokeWidth', 'radius', 'fillPaint', 'shadow'],
  line: ['opacity', 'blend', 'stroke', 'strokeWidth'],
})
// Vue stores the copied style in a reactive ref. Its nested values become Proxies,
// which structuredClone rejects; all style fields are JSON primitives/objects.
const copyStyleValue = value => value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value
function styleKind(layer) {
  return layer.type === 'rect' || layer.type === 'ellipse' ? 'shape' : layer.type
}
function copyLayerStyle(input, layerId) {
  const doc = normalizeDesign(input)
  const layer = doc.layers.find(item => item.id === layerId)
  if (!layer) throw new Error('找不到要复制样式的图层')
  const kind = styleKind(layer)
  const values = {}
  for (const key of STYLE_KEYS[kind]) if (Object.hasOwn(layer, key)) values[key] = copyStyleValue(layer[key])
  return { kind, values }
}
function applyLayerStyle(input, ids, style) {
  const doc = normalizeDesign(input)
  if (!style || !Object.hasOwn(STYLE_KEYS, style.kind) || !style.values || typeof style.values !== 'object') throw new Error('复制的样式无效')
  // The layer list permits selecting one member inside a group. Keep that
  // explicit selection; editableSelection still enforces whole-group locks.
  const explicit = new Set(selectionIds(doc, ids, { expandGroups: false }))
  const chosen = new Set(editableSelection(doc, ids).filter(id => explicit.has(id)))
  let applied = 0
  for (const layer of doc.layers) {
    if (!chosen.has(layer.id) || styleKind(layer) !== style.kind) continue
    for (const key of STYLE_KEYS[style.kind]) {
      if (Object.hasOwn(style.values, key)) layer[key] = copyStyleValue(style.values[key])
      else delete layer[key]
    }
    applied++
  }
  if (!applied) throw new Error('没有可应用该样式的未锁定图层')
  return { design: normalizeDesign(doc), applied }
}

const roundGeometry = value => Math.round(value * 1000) / 1000 || 0
function bounds(layer) {
  const angle = layer.rotation * Math.PI / 180
  const w = Math.abs(Math.cos(angle)) * layer.w + Math.abs(Math.sin(angle)) * layer.h
  const h = Math.abs(Math.sin(angle)) * layer.w + Math.abs(Math.cos(angle)) * layer.h
  return { x: layer.x + (layer.w - w) / 2, y: layer.y + (layer.h - h) / 2, w, h }
}
function union(layers) {
  const boxes = layers.map(bounds)
  const x = Math.min(...boxes.map(b => b.x)), y = Math.min(...boxes.map(b => b.y))
  return { x, y, w: Math.max(...boxes.map(b => b.x + b.w)) - x, h: Math.max(...boxes.map(b => b.y + b.h)) - y }
}

function layoutUnits(doc, layers) {
  const units = new Map()
  for (const layer of layers) {
    const id = groupForLayer(doc, layer.id)?.id || layer.id
    if (!units.has(id)) units.set(id, [])
    units.get(id).push(layer)
  }
  return [...units.values()]
}

function checkedSelection(doc, ids) {
  const chosen = doc.layers.filter(layer => ids.includes(layer.id))
  if (!chosen.length || editableSelection(doc, ids).length !== chosen.length || expandSelection(doc, ids).length !== chosen.length) {
    throw new Error('请选中未锁定的图层或完整分组')
  }
  return chosen
}

function distributeSelection(input, ids, axis, gap = null) {
  const doc = normalizeDesign(input)
  const size = axis === 'x' ? 'w' : 'h'
  const units = layoutUnits(doc, checkedSelection(doc, ids)).map(layers => ({ layers, box: union(layers) }))
    .sort((a, b) => a.box[axis] - b.box[axis])
  if (units.length < (gap === null ? 3 : 2)) throw new Error('均匀分布需要至少三个对象，指定间距需要至少两个对象')
  let cursor = units[0].box[axis]
  if (gap === null) {
    const last = units.at(-1).box
    const free = last[axis] + last[size] - cursor - units.reduce((sum, unit) => sum + unit.box[size], 0)
    if (free < -0.001) throw new Error('两端之间空间不足，请拉开距离或指定间距')
    gap = Math.max(0, free / (units.length - 1))
  }
  if (!Number.isFinite(gap) || gap < 0) throw new Error('间距须为非负数')
  for (const { layers, box } of units) {
    for (const layer of layers) layer[axis] = roundGeometry(layer[axis] + cursor - box[axis])
    cursor += box[size] + gap
  }
  return normalizeDesign(doc)
}

function scaleLayer(layer, scale) {
  layer.w = roundGeometry(layer.w * scale)
  layer.h = roundGeometry(layer.h * scale)
  if (layer.type === 'text') {
    layer.fontSize = roundGeometry(layer.fontSize * scale)
    layer.letterSpacing = roundGeometry(layer.letterSpacing * scale)
  }
  if (layer.strokeWidth !== undefined) layer.strokeWidth = roundGeometry(layer.strokeWidth * scale)
  if (layer.radius !== undefined) layer.radius = roundGeometry(layer.radius * scale)
  if (layer.shadow) {
    layer.shadow = { ...layer.shadow }
    for (const key of ['dxMm', 'dyMm', 'blurMm']) layer.shadow[key] = roundGeometry(layer.shadow[key] * scale)
  }
}

// 阵列的行列数含原件。矩阵排列只重排现有对象，完整组始终占一个位置。
function planArray(doc, ids, { columns, rows, gapX = 0, gapY = 0, grid = null, fit = false, arrange = false }) {
  const chosen = checkedSelection(doc, ids)
  const units = arrange ? layoutUnits(doc, chosen) : [chosen]
  if (grid) {
    columns = grid.columns
    rows = grid.rows
    gapX = gapY = grid.gap
  }
  if (![columns, rows].every(n => Number.isInteger(n) && n >= 1) ||
      ![gapX, gapY].every(n => Number.isFinite(n) && n >= 0)) throw new Error('请填写正整数行列数和非负间距')
  const count = arrange ? units.length : columns * rows
  if (count < 2) throw new Error('至少需要两个位置')
  if (arrange && count > columns * rows) throw new Error('网格位置不足，请增加行数或列数')
  const added = arrange ? 0 : (count - 1) * chosen.length
  if (doc.layers.length + added > LIMITS.layers) throw new Error(`阵列后超过 ${LIMITS.layers} 个图层，请减少行列数`)
  const origin = union(chosen)
  const boxes = units.map(union)
  const width = grid ? grid.spacingX : Math.max(...boxes.map(b => b.w))
  const height = grid ? grid.spacingY : Math.max(...boxes.map(b => b.h))
  const left = grid ? grid.margin : origin.x, top = grid ? grid.margin : origin.y
  const slots = Array.from({ length: count }, (_, i) => {
    const box = boxes[arrange ? i : 0]
    const scale = grid && fit ? Math.min(width / box.w, height / box.h) : 1
    const w = box.w * scale, h = box.h * scale
    if (w > width + 0.001 || h > height + 0.001) throw new Error('单格放不下原件，请选择等比适应或减少行列数')
    const x = left + (i % columns) * (width + gapX) + (width - w) / 2
    const y = top + Math.floor(i / columns) * (height + gapY) + (height - h) / 2
    if (x < -0.001 || y < -0.001 || x + w > doc.artboard.w + 0.001 || y + h > doc.artboard.h + 0.001) {
      throw new Error('排列会超出画布，请减少间距、行列数或改用均分画布')
    }
    return { x, y, w, h, scale }
  })
  return { slots, added, width, height, columns, rows }
}

function arraySelection(input, ids, options, makeId) {
  const doc = normalizeDesign(input)
  const plan = planArray(doc, ids, options)
  const chosen = checkedSelection(doc, ids)
  const units = options.arrange ? layoutUnits(doc, chosen) : [chosen]
  const copy = copyFactory(doc, chosen, makeId)
  const selectedIds = []
  // 先复制所有原始几何，再移动第一格，防止后面各格重复缩放。
  if (!options.arrange) while (units.length < plan.slots.length) units.push(copy())
  units.forEach((layers, i) => {
    const box = union(layers)
    const { x, y, scale } = plan.slots[i]
    for (const layer of layers) {
      const cx = x + (layer.x + layer.w / 2 - box.x) * scale
      const cy = y + (layer.y + layer.h / 2 - box.y) * scale
      if (scale !== 1) scaleLayer(layer, scale)
      layer.x = roundGeometry(cx - layer.w / 2)
      layer.y = roundGeometry(cy - layer.h / 2)
      selectedIds.push(layer.id)
    }
  })
  return { design: normalizeDesign(doc), selectedIds }
}
/** Apply one uniform scale and/or rotation about the visible group's shared box. */
function transformGroup(input, groupId, { scale = 1, rotation = 0 } = {}) {
  const doc = normalizeDesign(input)
  const group = doc.groups.find(item => item.id === groupId)
  if (!group) throw new Error('找不到图层组')
  if (!Number.isFinite(scale) || scale < 0.1 || scale > 4 || !Number.isFinite(rotation) || Math.abs(rotation) > 360) throw new Error('整组缩放或旋转超出有效范围')
  if (editableSelection(doc, group.layerIds).length !== group.layerIds.length) throw new Error('图层组包含锁定图层，请先解锁')
  const members = doc.layers.filter(layer => group.layerIds.includes(layer.id))
  const corners = members.flatMap(layer => {
    const cx = layer.x + layer.w / 2, cy = layer.y + layer.h / 2
    const radians = layer.rotation * Math.PI / 180, cos = Math.cos(radians), sin = Math.sin(radians)
    return [-1, 1].flatMap(sx => [-1, 1].map(sy => ({
      x: cx + sx * layer.w / 2 * cos - sy * layer.h / 2 * sin,
      y: cy + sx * layer.w / 2 * sin + sy * layer.h / 2 * cos,
    })))
  })
  const pivotX = (Math.min(...corners.map(point => point.x)) + Math.max(...corners.map(point => point.x))) / 2
  const pivotY = (Math.min(...corners.map(point => point.y)) + Math.max(...corners.map(point => point.y))) / 2
  const radians = rotation * Math.PI / 180, cos = Math.cos(radians), sin = Math.sin(radians)
  for (const layer of members) {
    const dx = (layer.x + layer.w / 2 - pivotX) * scale
    const dy = (layer.y + layer.h / 2 - pivotY) * scale
    const centerX = pivotX + dx * cos - dy * sin
    const centerY = pivotY + dx * sin + dy * cos
    scaleLayer(layer, scale)
    layer.x = roundGeometry(centerX - layer.w / 2)
    layer.y = roundGeometry(centerY - layer.h / 2)
    layer.rotation = roundGeometry(layer.rotation + rotation)
  }
  return normalizeDesign(doc)
}

module.exports = { groupForLayer, selectionIds, expandSelection, editableSelection, selectLayer, createGroup, ungroupSelection, duplicateSelection, removeSelection, reorderSelection, moveSelection, copyLayerStyle, applyLayerStyle, transformGroup,
  bounds, union, layoutUnits, distributeSelection, planArray, arraySelection }
