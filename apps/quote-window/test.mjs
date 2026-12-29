import test from 'node:test'
import assert from 'node:assert/strict'
import app from './index.js'
import { locate, prepare } from './quotes.js'

const make = (input, count = '1') => prepare({ input, task: '确认条件', count })
const check = (text, quote) => locate(make(text).context.index, quote)

test('example locates a cut condition and a fabricated join, then merges only corrected rows', async () => {
  const { context, prompt } = await app.prepare(app.example)
  assert.ok(prompt.includes(app.example.input))
  const raw = await app.demo(context)
  const result = await app.evaluate(context, raw)
  assert.deepEqual(result.table.states, ['ok', 'warn', 'bad', 'ok'])
  assert.match(result.table.rows[1][2], /但/)
  assert.match(result.table.rows[2][2], /拼接/)
  assert.match(result.table.rows[2][4], /纸质地图/)
  assert.doesNotMatch(result.followup, /C01|C04/)
  assert.doesNotMatch(result.downloads[0].data, /白桦公园|须有持票成人陪同|纸质地图/)
  const added =
    'C03 | 南门提供纸质地图 | 南门提供纸质地图，北门只提供电子导览。\nC02 | 儿童有条件免费 | 周末儿童可以免费入园，但须有持票成人陪同。'
  assert.equal((await app.evaluate(context, app.merge(context, raw, added))).status, 'ok')
  assert.deepEqual(result, await app.evaluate(context, raw))
})

test('line map preserves exact offsets through Chinese PDF wraps and English whitespace', () => {
  const wrapped = check(
    '第一行\r\n雨后游客可在东门领取\r\n纸质地图。\r\n其他。',
    '游客可在东门领取纸质地图。'
  )
  assert.equal(wrapped.lines, '2–3')
  assert.equal(wrapped.state, 'ok')
  assert.match(wrapped.note, /空白/)
  assert.match(wrapped.context, /领取 ↵ 纸质地图/)
  assert.equal(check('Open all  day on\nweekends.', 'Open all day on weekends.').state, 'ok')
  assert.equal(check('Open all day.', 'Open allday.').state, 'bad')
  assert.equal(check('价格为 128 元。', '价格为12元。').state, 'bad')
  assert.equal(check('票价为 128 元。', '票价为 12').state, 'warn')
})

test('warnings include omitted negation, exceptions, conditions, signs and repeated passages', () => {
  for (const [text, fragment] of [
    ['禁止进入单独开放的展厅。', '进入单独开放的展厅'],
    ['未成年人不可独自登船。', '可独自登船'],
    ['大厅免费开放，仅限持证观众。', '大厅免费开放'],
    ['The pass is not available on Mondays.', 'available on Mondays.'],
    ['All workshops are free except the evening session.', 'All workshops are free'],
    ['园区允许带水。但不允许外带食品。', '园区允许带水。'],
    ['气温降到 -12.5 摄氏度。', '12.5 摄氏度。'],
  ])
    assert.equal(check(text, fragment).state, 'warn', text)
  const multiple = check('甲地可免费参观。\n乙地可免费参观。', '可免费参观')
  assert.equal(multiple.label, '多处出现')
  assert.equal(multiple.lines, '1、2')
})

test('detect both explicit and silent splicing; never promote an absent quote', () => {
  const source = '北门供应苹果和橘子。\n东门可以领取三张明信片。'
  for (const fragment of ['北门供应……三张明信片。', '北门供应三张明信片。']) {
    const result = check(source, fragment)
    assert.match(result.label, /拼接/)
    assert.match(result.note, /苹果/)
    assert.equal(result.lines, '1、2')
  }
  assert.equal(check(source, '东门每日发放苹果').label, '未定位')
  assert.equal(check('上文说……细则另附。', '上文说……细则另附。').state, 'ok')
})

test('a located quote is not semantic validation; unknown and duplicate IDs remain visible', async () => {
  const { context, prompt } = make('这项活动需要提前预约。', '3')
  assert.doesNotMatch(prompt, /提前预约/)
  const result = await app.evaluate(
    context,
    [
      '| C01 | 无需预约 | 这项活动需要提前预约。 |',
      'C02 | 不正确 | ?',
      'C02 | 再次回答 | ?',
      'C99 | 额外题号 | ?',
    ].join('\n')
  )
  assert.equal(result.table.states[0], 'ok')
  assert.match(result.summary, /自行判断/)
  assert.match(result.table.rows[1][2], /重复/)
  assert.match(result.table.rows[2][2], /缺答/)
  assert.match(result.notes.at(-1), /1 行/)
})

test('empty material, invalid count and unparseable replies produce helpful errors', async () => {
  assert.throws(() => make(' '), /原文/)
  assert.throws(() => make('资料', '21'), /数量/)
  const { context } = make('原文内容')
  await assert.rejects(app.evaluate(context, '这是一段总结'), /C01/)
  await assert.rejects(app.evaluate(context, 'C01 | 总结 | ' + '长'.repeat(2501)), /太长/)
  assert.throws(() => app.merge(context, 'C01 | 总结 | ?', 'C01 | 补答 | ?\nC01 | 重复 | ?'), /重复/)
})
