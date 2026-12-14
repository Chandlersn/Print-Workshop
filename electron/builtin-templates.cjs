// 成品坐标系与 scripts/seed-assets.cjs 的 SVG viewBox 一致，字号为印刷磅值。
const serif = 'PP-NotoSerifSC'
const sans = 'PP-NotoSansSC'
const brush = 'PP-MaShanZheng'
const kai = 'PP-LXGWWenKai'
const display = 'PP-ZCOOLQingKeHuangYou'
const landscape = { id: 'a4-landscape', w: 297, h: 210 }
const portrait = { id: 'a4-portrait', w: 210, h: 297 }

function sheet(key, name, format, width, height, layout, rows) {
  const grid = layout?.mode === 'grid'
  return {
    id: 'tpl_builtin_v3_' + key, name, format,
    pageSize: grid ? portrait : landscape,
    background: 'print-bg/v3-' + key + '.svg',
    bgSize: { width, height }, layout,
    fields: rows.map(([column, x, y, fontSize, fontFamily, color, bold = false, align = 'center']) => ({
      column, label: column, x: +(100 * x / width).toFixed(3), y: +(100 * y / height).toFixed(3),
      fontSize, fontFamily, color, bold, align,
    })),
  }
}

module.exports = [
  sheet('honor', '荣誉证书 · 金桂', 'A4 横版', 1782, 1260, undefined, [
    ['姓名', 891, 481, 39, serif, '#42282a', true],
    ['奖项', 891, 717, 37, brush, '#972738'],
    ['单位', 891, 952, 16, serif, '#50382e', true],
    ['日期', 891, 1016, 14, serif, '#73523a'],
  ]),
  sheet('stars', '校园奖状 · 追光', 'A4 横版', 1782, 1260, undefined, [
    ['姓名', 891, 466, 46, kai, '#193768'],
    ['奖项', 891, 702, 39, display, '#d64320'],
    ['单位', 891, 925, 17, sans, '#213c69', true],
    ['日期', 891, 997, 14, sans, '#3c5173'],
  ]),
  sheet('peaks', '会议桌牌 · 青岚', 'A4 横版对折', 1782, 630, { mode: 'fold' }, [
    ['职务', 891, 76, 22, kai, '#86542a'],
    ['姓名', 891, 179, 76, serif, '#123e40', true],
    ['单位', 891, 439, 21, sans, '#1f5052'],
  ]),
  sheet('pulse', '参会证 · 律动', '85×54 mm · 十联', 850, 540,
    { mode: 'grid', itemW: 85, itemH: 54, showCutMarks: true }, [
      ['姓名', 64, 165, 21, sans, '#16224e', true, 'left'],
      ['单位', 64, 294, 9, sans, '#254276', false, 'left'],
      ['职务', 64, 409, 10, sans, '#2437ad', true, 'left'],
    ]),
  sheet('seat', '座位贴 · 明序', '90×60 mm · 八联', 900, 600,
    { mode: 'grid', itemW: 90, itemH: 60, showCutMarks: true }, [
      ['考场', 65, 60, 12, sans, '#174948', true, 'left'],
      ['姓名', 65, 230, 17, serif, '#182e31', true, 'left'],
      ['班级', 65, 437, 10, sans, '#254c4c', false, 'left'],
      ['座位号', 675, 218, 40, display, '#ab3620'],
    ]),
]
