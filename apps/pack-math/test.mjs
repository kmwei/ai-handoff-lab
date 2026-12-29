import { test } from 'node:test'
import assert from 'node:assert/strict'
import app from './index.js'
import { prepare, evaluate, quantity } from './core.js'
const make = (data = {}) => prepare({ ...app.example, ...data }).context
const ctx = make()
const reply = [
  'P1 | 30 | 0.25L | 7.5L | 500ml | 1980ml | 4 | 71.60',
  'P2 | 30 | 2个 | 60个 | 12个 | 25个 | 2 | 17.00',
  'P3 | 30 | 35克 | 1.05公斤 | 200g | 0.5kg | 2 | 44.00',
  '合计 | 132.60',
].join('\n')
test('example catches both multipack and stock mistakes, distinguishing budgets', () => {
  const out = evaluate(ctx, app.demo())
  assert.equal(out.status, 'warn')
  assert.match(out.table.rows[0].at(-1), /每包总量 990ml → 1980ml/)
  assert.match(out.table.rows[1].at(-1), /库存 0个 → 12个/)
  assert.equal(out.table.rows[0][6], '920ml')
  assert.match(out.summary, /超预算 72.70 元/)
  assert.match(out.summary, /预算余 7.40 元/)
  assert.match(out.downloads[0].data, /4 包 × 6×330ml/)
})
test('compatible units, precision, multiplication order, price to cents', () => {
  assert.equal(evaluate(ctx, reply).status, 'ok')
  assert.deepEqual(quantity('24*330ml', true), quantity('330毫升×24', true))
  const x = make({ people: '3', budget: '0.10', items: '丝带 | 0.1米 | 0 | 0.3米 | 0.10' })
  assert.equal(evaluate(x, 'P1 | 3 | 0.1米 | 0.3米 | 0 | 0.3米 | 1 | 0.10\n合计 | 0.10').status, 'ok')
})
test('repeat purchases counted, omissions restored, declared sum compared', () => {
  const data = evaluate(ctx, [reply.split('\n')[0], reply.split('\n')[0], '合计 | 100'].join('\n'))
  assert.match(data.summary, /143.20/)
  assert.equal(data.metrics[1].value, 2)
  assert.equal(data.metrics[2].value, 1)
  assert.match(data.notes[0], /不符/)
  assert.match(data.downloads[0].data, /纸杯/)
})
test('a shortfall or a bad unit is reported even when price and summary agree', () => {
  const out = evaluate(
    ctx,
    reply.replace('30 | 0.25L | 7.5L', '20 | 0.1L | 7kg').replace('4 | 71.60', '3 | 71.60')
  )
  const desc = out.table.rows[0].at(-1)
  for (const message of ['人数', '每人量', '单位不兼容', '还缺 1060ml', '53.70'])
    assert.ok(desc.includes(message))
})
test('excess stock never produces a negative purchase, zero budget respected', () => {
  const data = make({ people: '2', items: '海报 | 1张 | 8张 | 20张 | 5', budget: '0' })
  const report = evaluate(data, 'P1 | 2 | 1张 | 2张 | 8张 | 20张 | 0 | 0\n合计 | 0')
  assert.equal(report.status, 'ok')
  assert.equal(report.metrics[0].value, 0)
  assert.match(report.downloads[0].data, /无需采购/)
  assert.equal(evaluate(make({ budget: '0' }), reply).status, 'bad')
})
test('wrong dimensions, duplicate names, bad amounts and unknown ids', () => {
  assert.throws(() => make({ items: '水 | 2g | 1L | 500g | 3' }), /单位不兼容/)
  assert.throws(() => make({ items: '杯 | 1个 | 0 | 3.5个 | 2' }), /整数/)
  assert.throws(() => make({ items: '杯 | 1个 | 0 | 0个 | 2' }), /大于零/)
  assert.throws(() => make({ items: app.example.items + '\n纸 杯 | 1个 | 0 | 12个 | 1' }), /重复/)
  assert.throws(() => make({ people: '-3' }), /正整数/)
  assert.throws(() => make({ budget: '1.234' }), /小数/)
  assert.throws(() => evaluate(ctx, 'P99 | 2'), /编号/)
  assert.throws(() => evaluate(ctx, 'P1 | 2'), /八列/)
  assert.throws(() => evaluate(ctx, reply + '\n合计 | 0'), /只保留/)
})
