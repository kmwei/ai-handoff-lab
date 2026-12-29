import test from 'node:test'
import assert from 'node:assert/strict'
import Papa from 'papaparse'
import app from './index.js'
import { readSheet } from './relay.js'

const answer = (r, value) => [r.id, r.code, value].join(' | ')
const exported = (report) => Papa.parse(report.downloads[0].data).data
const read = (input, options = {}) => readSheet({ input, column: '内容', task: '翻译', ...options })

test('example sends only one column, locates misplaced code and missing row, then repairs both', async () => {
  const { context, prompts } = await app.prepare(app.example)
  const snapshot = structuredClone(context)
  assert.equal(prompts.length, 2)
  assert.doesNotMatch(JSON.stringify(prompts), /A107|优先回电|内部备注|A111/)
  const reply = await app.demo(context)
  const report = await app.evaluate(context, reply)
  assert.deepEqual(report.table.states, ['ok', 'bad', 'ok', 'warn', 'ok'])
  assert.match(report.table.rows[1][3], /其他行/)
  const [a, b, , d] = context.rows
  assert.ok(
    report.followup.includes(b.id) && report.followup.includes(d.id) && !report.followup.includes(a.id)
  )
  const update = app.merge(context, reply, [answer(d, '物流'), answer(b, '退换')].join('\n'))
  const fixed = await app.evaluate(context, update)
  assert.equal(fixed.status, 'ok')
  assert.deepEqual(
    exported(fixed)
      .slice(1)
      .map((r) => [r[0], r.at(-2)]),
    [
      ['A107', '物流'],
      ['A108', '退换'],
      ['A109', '其他'],
      ['A110', '物流'],
      ['A111', '退换'],
    ]
  )
  assert.deepEqual(context, snapshot)
  assert.deepEqual(report, await app.evaluate(context, reply))
})

test('BOM, tabs, multiline cells, quotes and answer delimiters survive a round trip', async () => {
  const input = '\ufeff编号,内容\r\n001,"初夏,\r\n海岸""公园"""\r\n002,🌿'
  const context = read(input)
  const [first, second] = context.rows
  assert.equal(first.input, '初夏,\r\n海岸"公园"')
  const result = await app.evaluate(
    context,
    [answer(second, 'leaf'), answer(first, 'park | beach')].join('\n')
  )
  assert.equal(result.status, 'ok')
  assert.equal(exported(result)[1][0], '001')
  assert.equal(exported(result)[1][1], first.input)
  assert.equal(exported(result)[1][2], 'park | beach')
  const tsv = read('编号\t内容\n1\t你好,世界\n2\t再见')
  assert.equal(tsv.rows[0].input, '你好,世界')
  const single = read('内容\n一条\n两条')
  assert.equal(single.rows.length, 2)
})

test('keyed rows survive reordering while changed source or task invalidates stale values', async () => {
  const make = (records, task) =>
    read('编号,内容\n' + records, { identity: '编号', task: task ?? '翻译' })
  const source = make('1,Apple\n2,Apple')
  const reply = source.rows.map((r) => answer(r, '苹果')).join('\n')
  assert.notEqual(source.rows[0].code, source.rows[1].code)
  assert.equal((await app.evaluate(make('2,Apple\n1,Apple'), reply)).status, 'ok')
  const changed = await app.evaluate(make('2,Apple\n1,Pear'), reply)
  assert.match(changed.table.rows[1][3], /过期/)
  assert.equal(exported(changed)[2].at(-2), '')
  assert.equal((await app.evaluate(make('1,Apple\n2,Apple', '分类'), reply)).metrics[0].value, 0)
})

test('preserve unknowns, identical duplicates, conflicts across rounds and explicit confirmation', async () => {
  const context = read('内容\n订单')
  const [row] = context.rows
  const first = answer(row, '物流')
  const second = answer(row, '退换')
  const duplicate = await app.evaluate(context, first + '\n' + first + '\nR9999 | 01234567 | 其他')
  assert.equal(duplicate.metrics[2].value, 1)
  assert.equal(duplicate.metrics[3].value, 1)
  for (const reply of [first + '\n' + second, app.merge(context, first, second)]) {
    const conflict = await app.evaluate(context, reply)
    assert.match(conflict.table.rows[0][3], /冲突/)
    assert.equal(exported(conflict)[1].at(-2), '')
    assert.equal((await app.evaluate(context, app.merge(context, reply, second))).status, 'ok')
  }
  assert.equal((await app.evaluate(context, answer(row, '?'))).metrics[1].value, 1)
})

test('download quotes cells and neutralizes formulas in source, headers and model output', async () => {
  const ctx = read('内容,=标题,AI 结果\n=1+2,@原文,正常\n+1,-2,ok')
  const result = await app.evaluate(ctx, ctx.rows.map((r) => answer(r, '\u200b=1+3')).join('\n'))
  const output = exported(result)
  assert.equal(output[0][1], "'=标题")
  assert.equal(output[0][3], 'AI 结果_')
  assert.deepEqual(output[1].slice(0, 4), ["'=1+2", "'@原文", '正常', "'\u200b=1+3"])
  assert.deepEqual(output[2].slice(0, 2), ["'+1", "'-2"])
})

test('reject malformed input, ambiguous headers, repeated keys, empty tasks and unlabelled output', async () => {
  for (const input of [
    '',
    '内容',
    '内容,内容\n1,2',
    '编号,内容\n1',
    '编号,内容\n1,"未闭合',
    '内容,编号\n,2',
  ]) {
    assert.throws(() => read(input), Error)
  }
  assert.throws(() => read('编号,内容\n1,甲\n1,乙', { identity: '编号' }), /重复/)
  assert.throws(() => read('内容\n1', { task: ' ' }), /任务/)
  assert.throws(() => read('内容\n1', { size: '0' }), /每批/)
  assert.throws(() => read('内容\n1', { column: '不存在' }), /列名/)
  assert.throws(() => read('内容\n' + 'x\n'.repeat(2501)), /2500/)
  await assert.rejects(app.evaluate(read('内容\n1'), '没有编号的结果'), /格式/)
})
