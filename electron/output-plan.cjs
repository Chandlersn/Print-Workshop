// 界面与正式出片按同一顺序分组，索引始终相对于本次选中的记录。
function groupRows(rows, column) {
  const groups = new Map()
  rows.forEach((row, i) => {
    const key = Object.hasOwn(row, column) ? String(row[column] ?? '').trim() : ''
    if (!groups.has(key)) groups.set(key, { name: key || '未填写', rows: [] })
    groups.get(key).rows.push(i)
  })
  return [...groups.values()]
}

function paperLayout(spec, layout) {
  const { w, h } = spec
  return { w, h, kind: layout.fold ? 'fold' : layout.reason ? 'invalid' : layout.enabled ? 'grid' : 'single',
    itemW: layout.itemW, itemH: layout.itemH, perPage: layout.perPage || 1 }
}

function duplexAxis(front, back, edge) {
  if (!['longEdge', 'shortEdge'].includes(edge)) throw Error('请选择长边或短边翻页')
  if (front.w !== back.w || front.h !== back.h) throw Error('正反面纸张尺寸或方向不一致，请更换背面模板')
  if (![front.kind, back.kind].every(kind => ['grid', 'single'].includes(kind))) throw Error('双面只支持单页或有效的多联版式')
  if (front.kind !== back.kind || front.itemW !== back.itemW || front.itemH !== back.itemH) throw Error('正反面需使用相同的版式和单格尺寸')
  // 竖向纸张长边翻页对调左右格位，横向纸张长边翻页对调上下格位。
  return (front.h >= front.w) === (edge === 'longEdge') ? 'x' : 'y'
}
module.exports = { groupRows, paperLayout, duplexAxis }
