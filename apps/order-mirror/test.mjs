import { test } from 'node:test'
import assert from 'node:assert/strict'
import app from './index.js'
import { prepare, evaluate, demo } from './core.js'

const build = (data) => prepare({ ...app.example, ...data }, () => 0.31)
const { context } = build()
const stable = context.rounds
  .map((rs) =>
    [
      ...rs.map((r) =>
        [r.code, r.id === 0 ? '10,8,7' : '8,8,8', r.id === 0 ? '8.60' : '8', '理由'].join('|')
      ),
      '推荐 | ' + rs.find((r) => r.id === 0).code,
    ].join('\n')
  )
  .join('\n')
test('rounds hide names, move each candidate and never reuse a label', () => {
  for (const n of [2, 3, 4, 5, 6, 7, 8]) {
    const input = Array.from({ length: n }, (_, i) => '私有标签' + i + ' | 展示材料' + i).join('\n')
    const { context: ctx, prompts } = build({ plans: input })
    assert.equal(new Set(ctx.rounds.flat().map((x) => x.code)).size, 2 * n)
    assert.ok(ctx.rounds[0].every((r, i) => ctx.rounds[1][i].id !== r.id))
    for (const p of prompts) assert.doesNotMatch(p.text, /私有标签|25,35,40/)
  }
})
test('same choice in different positions survives independent sorting and weight trial', () => {
  const report = evaluate(context, stable.split('\n').reverse().join('\n'))
  assert.equal(report.status, 'ok')
  assert.equal(report.metrics[1].value, '否')
  assert.equal(report.table.rows[0][5], '8.10')
  assert.equal(report.table.rows[0][1], '河畔店 · 推荐')
})
test('example exposes position repetition, flip and arithmetic discrepancy', () => {
  const result = evaluate(context, demo(context))
  assert.equal(result.metrics[1].value, '是')
  assert.equal(result.metrics[2].value, '第 1 位')
  assert.equal(result.metrics[3].value, 1)
  assert.match(result.notes.join(''), /无法据此认定/)
})
test('malformed scores, copied reply, unknown and missing labels are rejected', () => {
  assert.throws(() => evaluate(context, stable + '\n' + stable), /重复/)
  assert.throws(() => evaluate(context, stable.replace('10,8,7', '11,8,7')), /整数/)
  assert.throws(() => evaluate(context, '??? | 8,8,8 | 8 | 理由'), /标签/)
  assert.throws(() => evaluate(context, stable.split('\n').slice(1).join('\n')), /缺少/)
  assert.throws(() => evaluate(context, stable.replace(/推荐[^\n]+/, '')), /推荐/)
})
test('non-leading recommendation and ties are evaluated against recalculated scores', () => {
  const wrong = stable.replace(
    /推荐 [|] \w+/,
    '推荐 | ' + context.rounds[0].find((r) => r.id !== 0).code
  )
  assert.ok(evaluate(context, wrong).notes.some((x) => x.includes('不符')))
  const tied = stable.replaceAll('10,8,7|8.60', '8,8,8|8')
  assert.equal(evaluate(context, tied).status, 'ok')
})
test('duplicate and very similar content; invalid weights', () => {
  assert.throws(() => build({ plans: 'A | 青山店\nB | 青山 店。' }), /重复/)
  assert.throws(() => build({ weights: '费用 | 95' }), /100/)
  assert.throws(() => build({ alternate: '1,99' }), /一一对应/)
  const text = '同一处安静宽敞的场地可容纳十人读书讨论活动，步行到达'
  assert.match(build({ plans: 'A | ' + text + '甲\nB | ' + text + '乙' }).notes.join(''), /非常接近/)
})
