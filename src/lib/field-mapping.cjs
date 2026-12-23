// 只比较列名和显示名，不猜测内容、不改写源表。最终绑定始终使用目录返回的原始 key。
const groups = [
  ['姓名', '名字', '学员姓名', '学生姓名', '考生姓名', '选手姓名', '参赛者姓名', '获奖人姓名', '参会人姓名', '员工姓名', '姓名全称', 'name', 'full name'],
  ['单位', '单位名称', '所属单位', '工作单位', '学校', '学校名称', '所在学校', '院校', '公司', '公司名称', 'organization', 'company', 'school'],
  ['奖项', '获奖项目', '获奖名称', '奖项名称', '奖级', '获奖等级', '奖项等级', '奖别', '奖次', 'award', 'prize'],
  ['日期', '颁发日期', '获奖日期', '发证日期', '颁奖日期', 'date'],
  ['职务', '职务名称', '职位', '岗位', '岗位名称', 'job title', 'position'],
  ['考场', '考场号', '考场名称', '考场编号', 'exam room'],
  ['班级', '所在班级', '班级名称', '班别', 'class'],
  ['座位号', '座号', '座位', '座位编号', 'seat', 'seat number'],
  ['编号', '人员编号', '唯一编号', 'id'],
  ['学号', '学生编号', 'student id'],
  ['部门', '所属部门', '部门名称', 'department'],
]
function comparable(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase().replace(/[\s_-]+/g, '')
}
const synonyms = new Map()
for (const group of groups) for (const name of group) synonyms.set(comparable(name), group[0])

// 同一列可印多次（文字、二维码、条件），只对照一次。仅作条件的列不要求开启「印」。
function sources(template) {
  const entries = new Map()
  for (const field of template.fields || []) {
    const key = field.column || field.key
    if (key && !entries.has(key)) entries.set(key, { key, label: field.label || key, printable: true })
  }
  for (const field of template.fields || []) {
    const key = field.when?.column
    if (key && !entries.has(key)) entries.set(key, { key, label: key, printable: false })
  }
  return [...entries.values()]
}

function suggestFieldMappings(template, columns) {
  const candidates = columns.map(c => ({
    key: c.key, names: [comparable(c.key), comparable(c.alias)].filter(Boolean),
  }))
  const rows = sources(template).map(source => {
    const names = [comparable(source.key), comparable(source.label)].filter(Boolean)
    const groups = new Set(names.map(name => synonyms.get(name)).filter(Boolean))
    // 重复表头有不同的存储键（例如「姓名」「姓名_2」）。别名同名时也要用户选。
    const exact = candidates.filter(c => c.names.some(name => names.includes(name)))
    const matches = exact.length ? exact : candidates.filter(c => c.names.some(name => groups.has(synonyms.get(name))))
    return {
      ...source,
      target: matches.length === 1 ? matches[0].key : '',
      reason: !matches.length ? 'missing' : matches.length > 1 ? 'ambiguous' : exact.length ? 'exact' : 'synonym',
    }
  })
  // 两个不同字段争用一个候选列时，保留唯一精确匹配，其他留给用户核对。
  const proposed = new Map()
  for (const row of rows) {
    if (!row.target) continue
    if (!proposed.has(row.target)) proposed.set(row.target, [])
    proposed.get(row.target).push(row)
  }
  for (const group of proposed.values()) {
    if (group.length < 2) continue
    const exact = group.filter(r => r.reason === 'exact')
    for (const row of group) {
      if (exact.length === 1 && row === exact[0]) continue
      row.target = ''
      row.reason = 'ambiguous'
    }
  }
  return rows
}

function applyFieldMappings(template, datasetId, columns, mapping) {
  if (!datasetId) throw Error('请选择目标名单')
  const targets = new Map(columns.map(c => [c.key, c]))
  const used = new Set()
  for (const source of sources(template)) {
    const target = targets.get(mapping.get(source.key))
    if (!target) throw Error(`请选择「${source.label}」对应的名单列`)
    if (source.printable && target.printOn !== true) throw Error(`请先给「${target.alias || target.key}」开启「印」`)
    if (used.has(target.key)) throw Error('不同字段选择了同一列，请重新核对')
    used.add(target.key)
  }
  // 保留自定义显示名、版式、二维码前缀等。按原始键一次性替换，支持两列互换。
  const copy = JSON.parse(JSON.stringify(template))
  copy.datasetId = datasetId
  for (const field of copy.fields || []) {
    const key = field.column || field.key
    if (key) {
      field.column = mapping.get(key)
      if (field.key) field.key = field.column
    }
    if (field.when?.column) field.when.column = mapping.get(field.when.column)
  }
  return copy
}

module.exports = { suggestFieldMappings, applyFieldMappings }
