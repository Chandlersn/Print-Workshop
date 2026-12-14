// CSV、Excel 和合并后的名单共用上限。按最终矩形检查，避免稀疏输入补齐后占用过多内存。
const LIMITS = Object.freeze({
  bytes: 64 * 1024 * 1024,
  sheets: 64,
  rows: 200000,
  cols: 1024,
  cells: 2000000,
  cellChars: 30000,
})

function assertDimensions(label, rows, cols, previousCells = 0, limits = LIMITS) {
  if (rows > limits.rows) throw new Error(`${label}超过 ${limits.rows} 行上限，请先拆分。`)
  if (cols > limits.cols) throw new Error(`${label}超过 ${limits.cols} 列上限，请先裁剪。`)
  if (previousCells + rows * cols > limits.cells) {
    throw new Error(`${label}合计超过 ${limits.cells} 个单元格上限，请先拆分。`)
  }
}

module.exports = { LIMITS, assertDimensions }
