'use strict'
const assert = require('node:assert/strict')
const { buildColumns } = require('../electron/keys.cjs')
const { suggestFieldMappings, applyFieldMappings } = require('../src/lib/field-mapping.cjs')
const builtins = require('../electron/builtin-templates.cjs')

const columns = names => buildColumns(names).map(column => ({ ...column, printOn: true }))
const suggestions = (template, catalog) => new Map(suggestFieldMappings(template, catalog).map(r => [r.key, r.target]))
const template = keys => ({ id: 'tpl', datasetId: 'source', fields: keys.map(column => ({ column })) })

const catalog = columns(['学生姓名', '工作单位', '职位', '所在班级', '考场编号', '座号', '获奖等级', '颁发日期'])
for (const original of builtins) {
  const before = JSON.stringify(original)
  const map = suggestions(original, catalog)
  const result = applyFieldMappings(original, 'local', catalog, map)
  assert.equal(result.datasetId, 'local')
  assert.equal(result.id, original.id)
  assert.deepEqual(result.fields.map(f => f.column), [...map.values()])
  for (const [i, f] of result.fields.entries()) {
    assert.deepEqual({ ...f, column: original.fields[i].column }, original.fields[i], '保留版式和显示名')
  }
  assert.equal(JSON.stringify(original), before, '不修改内置原件')
}

const name = template(['姓名'])
assert.equal(suggestions(name, columns(['姓名', '学员姓名'])).get('姓名'), '姓名')
assert.equal(suggestions(name, columns(['学员姓名', '学生姓名'])).get('姓名'), '')
assert.equal(suggestions(name, columns(['姓名', '姓名'])).get('姓名'), '')
assert.equal(suggestions(name, columns(['家长姓名'])).get('姓名'), '')
assert.equal(suggestions(name, columns(['FULL Name'])).get('姓名'), 'FULL_Name')
assert.equal(suggestions(name, [{ key: 'real_key', alias: ' 姓 名 ', printOn: true }]).get('姓名'), 'real_key')
const cross = template(['姓名', '学员姓名'])
assert.deepEqual([...suggestions(cross, columns(['学生姓名'])).values()], ['', ''])
assert.deepEqual([...suggestions(cross, columns(['姓名'])).values()], ['姓名', ''])
const choice = new Map([['姓名', '姓名'], ['学员姓名', '姓名']])
assert.throws(() => applyFieldMappings(cross, 'target', columns(['姓名']), choice), /同一列/)
assert.throws(() => applyFieldMappings(name, '', columns(['姓名']), choice), /目标名单/)
assert.throws(() => applyFieldMappings(name, 'target', columns(['工号']), choice), /对应的名单列/)
assert.throws(() => applyFieldMappings(name, 'target', buildColumns(['姓名']), choice), /开启/)

const repeated = { fields: [
  { column: '甲', label: '参会人', when: { column: '身份', op: 'eq', value: '嘉宾' } },
  { key: '甲', kind: 'qr', qrPrefix: 'A:' },
  { column: '乙', when: { column: '甲', op: 'filled' } },
] }
const swap = new Map([['甲', '乙'], ['乙', '甲'], ['身份', '组别']])
const target = [...columns(['甲', '乙']), ...buildColumns(['组别'])]
assert.deepEqual(suggestFieldMappings(repeated, target).map(s => [s.key, s.printable]),
  [['甲', true], ['乙', true], ['身份', false]])
const result = applyFieldMappings(repeated, 'target', target, swap)
assert.deepEqual(result.fields, [
  { column: '乙', label: '参会人', when: { column: '组别', op: 'eq', value: '嘉宾' } },
  { key: '乙', column: '乙', kind: 'qr', qrPrefix: 'A:' },
  { column: '甲', when: { column: '乙', op: 'filled' } },
])
assert.equal(repeated.fields[1].key, '甲')
assert.equal(repeated.fields[0].when.column, '身份')
assert.throws(() => applyFieldMappings(repeated, 'target', columns(['甲', '乙']), swap), /身份/)
console.log('FIELD_MAPPING_OK 五套内置、别名、冲突、列开关、条件、二维码及原件保护')
