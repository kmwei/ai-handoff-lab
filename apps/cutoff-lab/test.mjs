import test from 'node:test'
import assert from 'node:assert/strict'
import app from './index.js'
import { plan, run } from './rules.js'

const make = (input, digits = 'auto') => plan({ input, digits })
const answer = (c) => c.id + ' | ' + c.expected

test('cross-category demo tests equality, priority and a true one-step contrast', async () => {
  const { context, prompt, table } = await app.prepare(app.example)
  const snapshot = structuredClone(context)
  assert.equal(context.cases.length, 18)
  assert.match(prompt, /T05　偏远=否，金额=99.90，件数=2/)
  assert.ok(
    prompt
      .split('待判断的输入')
      .at(-1)
      .split('\n')
      .every((line) => !/加价|常规|免运/u.test(line))
  )
  assert.equal(table.heads.length, 4)
  assert.ok(context.notes.some((note) => note.includes('同时满足')))
  const reply = await app.demo(context)
  const result = await app.evaluate(context, reply)
  assert.deepEqual(
    result.metrics.map((m) => m.value),
    [16, 2, 0]
  )
  assert.match(result.notes[0], /T05 与 T02/)
  assert.equal(result.table.rows[4][3], '免运')
  assert.equal(result.table.rows[17][3], '加价')
  assert.match(result.followup, /T05/)
  assert.doesNotMatch(result.followup, /T01|T11/)
  const merged = app.merge(context, reply, 'T18 | 加价\nT05 | 免运')
  assert.equal((await app.evaluate(context, merged)).status, 'ok')
  assert.deepEqual(snapshot, context)
})

test('decimal values are exact even beyond binary floating point precision', () => {
  const context = make('金额 ≥ 999999999999.999999 → 免运\n其他 -> 常规')
  assert.deepEqual(
    context.cases.map((c) => c.values[0]),
    ['999999999999.999998', '999999999999.999999', '1000000000000.000000']
  )
  assert.deepEqual(
    context.cases.map((c) => c.expected),
    ['常规', '免运', '免运']
  )
  const cents = make('重量 > 0.10 -> 付费\n默认 -> 免运')
  assert.deepEqual(
    cents.cases.map((c) => c.values[0]),
    ['0.09', '0.10', '0.11']
  )
  assert.deepEqual(
    cents.cases.map((c) => c.expected),
    ['免运', '免运', '付费']
  )
  assert.deepEqual(
    make('金额 < 100 -> 普通\n否则 -> 优惠', '2').cases.map((c) => c.values[0]),
    ['99.99', '100.00', '100.01']
  )
})

test('ranges, nonnegative bounds and adjacent thresholds deduplicate shared neighbours', () => {
  const tiers = make('年龄 < 6 -> 免票\n年龄 >= 6 且 年龄 < 12 -> 半票\n其他 -> 全票')
  assert.deepEqual(
    tiers.cases.map((c) => c.expected),
    ['免票', '半票', '半票', '半票', '全票', '全票']
  )
  const consecutive = make('件数 = 0 -> 无\n件数 <= 1 -> 单件\n其他 -> 多件')
  assert.deepEqual(
    consecutive.cases.map((c) => c.values[0]),
    ['0', '1', '2']
  )
  assert.deepEqual(
    consecutive.cases.map((c) => c.expected),
    ['无', '单件', '多件']
  )
  const hidden = make('数量 >= 0 -> 普通\n数量 > 3 -> 多件\n其他 -> 兜底')
  assert.ok(hidden.notes.some((n) => n.includes('未选中第 2、3 行')))
})

test('AND binds tighter than OR, categorical fields have a catch-all and exceptions win', () => {
  const rules = make('地区 = 海岛 -> 另议\n会员 = 是 或 地区 != 市内 且 数量 >= 3 -> 免运\n其他 -> 常规')
  const evaluate = (...args) => rules.cases.find((c) => c.values.join(',') === args.join(',')).expected
  assert.equal(evaluate('海岛', '是', '4'), '另议')
  assert.equal(evaluate('市内', '是', '2'), '免运')
  assert.equal(evaluate('市内', '否', '4'), '常规')
  assert.equal(evaluate('其他', '否', '3'), '免运')
  assert.equal(evaluate('其他', '否', '2'), '常规')
})

test('grade tolerates presentation only, distinguishing unknowns, duplicates, missing and wrong answers', () => {
  const context = make('年龄 >= 12 -> 10.00\n其他 -> 5.50')
  assert.equal(run(context, context.cases.map(answer).reverse().join('\n')).status, 'ok')
  assert.equal(run(context, '| T01 | 5.5 |\n| T02 | 10 |\n**T03**: 10.0').status, 'ok')
  const report = run(context, 'T01 | 5.5元\nT02 | 10\nT02 | 10\nT99 | 5.5')
  assert.deepEqual(
    report.table.rows.map((row) => row.at(-1)),
    ['结果不符', '题号重复', '未答']
  )
  assert.match(report.notes.at(-1), /未识别/)
  assert.doesNotMatch(report.notes[0], /一步反例/)
  assert.throws(() => app.merge(context, 'T01 | 5.50', 'T01 | 5.50\nT1 | 10'), /重复/)
})

test('invalid, overly broad or executable-looking inputs cannot become test cases', () => {
  for (const rule of [
    '',
    '其他 -> 结束',
    '金额 >= 5 -> 普通',
    '其他 -> 结束\n金额 >= 5 -> 普通',
    '金额 = -5 -> 普通\n其他 -> A',
    '金额 > 免费 -> A\n其他 -> B',
    '件数 > 0.0000001 -> 多件\n其他 -> A',
    '金额 >= 1元 -> A\n其他 -> B',
    '会员 = 是 -> A\n会员 >= 1 -> B\n其他 -> C',
    'a = 1 -> A\nb = 2 -> B\nc = 3 -> C\nd = 4 -> D\ne = 5 -> E\n其他 -> F',
    '数量 = alert(1) -> 普通\n其他 -> 停止',
    '(数量>1 或 地区=上海) 且 名称=甲 -> A\n其他 -> B',
  ])
    assert.throws(() => make(rule), Error, rule)
  const context = make('件数>=1 -> A\n其他 -> B')
  assert.throws(() => run(context, 'A B'), /题号/)
})
