import { test } from 'node:test'
import assert from 'node:assert/strict'
import app from './index.js'
import { interval, prepare, evaluate } from './core.js'
const ctx = prepare(app.example).context
const reply = 'T1 | 20:30-21:20\nT2 | 22:55-23:20\nT3 | 次日00:10-次日00:45'
const single = (data = {}) =>
  prepare({ date: '2030-02-28', windows: '23:00-次日01:00', tasks: '收拾 | 30 | 10 | 10', ...data })
    .context

test('valid schedule and simultaneous tasks touching exactly at their buffer boundary', () => {
  assert.equal(evaluate(ctx, reply).status, 'ok')
  assert.equal(evaluate(ctx, reply.replace('22:55-23:20', '22:50-23:15')).status, 'ok')
  assert.match(
    evaluate(ctx, reply.replace('22:55-23:20', '22:49-23:14')).table.rows[2][2],
    /少留 1 分钟/
  )
})
test('sample identifies a short task, repairs only it and leaves the rest intact', () => {
  const out = evaluate(ctx, app.demo(ctx))
  assert.match(out.table.rows[2][2], /还差 5 分钟/)
  assert.match(out.table.rows[2][2], /少留 10 分钟/)
  assert.equal(out.metrics[3].value, 1)
  const fixed = out.table.rows
    .slice(1)
    .map((r, i) => 'T' + (i + 1) + ' | ' + r[3])
    .join('\n')
  assert.equal(evaluate(ctx, fixed).status, 'ok')
})
test('missing, shifted fixed item, duplicate and unknown ids', () => {
  const out = evaluate(ctx, 'F1 | 20:30-21:00\nT1 | 21:45-22:20\nT2 | ?')
  assert.equal(out.metrics[1].value, 2)
  assert.match(out.table.rows[0][2], /固定/)
  assert.match(out.table.rows[1][2], /重叠/)
  assert.throws(() => evaluate(ctx, reply + '\nT2 | ?'), /多次/)
  assert.throws(() => evaluate(ctx, 'T77 | 08:00-09:00'), /编号/)
})
test('midnight, leap date, floating calendar export and wrapped Unicode names', () => {
  assert.deepEqual(interval('23:50-00:20'), { start: 1430, end: 1460 })
  const data = single({ tasks: '会议;甲,乙' + '午'.repeat(32) + ' | 30 | 10 | 10' })
  const report = evaluate(data, 'T1 | 23:50-00:20')
  assert.equal(report.status, 'ok')
  const ics = report.downloads[0].data
  assert.match(ics, /DTSTART:20300228T234000/)
  assert.match(ics, /DTEND:20300301T003000/)
  assert.match(ics, /会议\\;甲\\,乙/)
  assert.ok(ics.split('\r\n').every((l) => Buffer.byteLength(l) <= 75))
  assert.throws(() => single({ date: '2030-02-29' }), /日期/)
  assert.doesNotThrow(() => single({ date: '2032-02-29' }))
})
test('out of window repair is minimal; impossible never exports', () => {
  const near = evaluate(single(), 'T1 | 23:05-23:35')
  assert.equal(near.table.rows[0][3], '23:10–23:40')
  const impossible = evaluate(single({ windows: '23:00-23:49' }), 'T1 | ?')
  assert.equal(impossible.status, 'bad')
  assert.deepEqual(impossible.downloads, [])
})
test('validates configuration and clock boundaries', () => {
  assert.throws(() => single({ fixed: 'A | 20:00-21:00 | 0 | 10\nB | 21:05-22:00' }), /相撞/)
  assert.throws(() => single({ tasks: 'A | -1' }), /时长/)
  assert.throws(() => interval('08:00-24:30'), /时间/)
  assert.throws(() => interval('12:00-12:00'), /结束/)
  assert.throws(() => interval('次日10:00-09:00'), /结束/)
})
test('finds an earlier slot for a previously missing item with no change to existing work', () => {
  const data = single({ windows: '09:00-10:30', tasks: '备货 | 30\n提货 | 60' })
  const report = evaluate(data, 'T1 | 10:00-10:30')
  assert.equal(report.table.rows[0][3], '10:00–10:30')
  assert.equal(report.table.rows[1][3], '09:00–10:00')
})

test('only the necessary task is shortened, including when both are longer than their minimums', () => {
  const data = single({ windows: '09:00-10:20', tasks: '装车 | 20\n整理 | 20' })
  const result = evaluate(data, 'T1 | 09:00-10:00\nT2 | 10:00-10:50')
  assert.equal(result.metrics[3].value, 1)
  assert.equal(result.table.rows[0][3], '09:00–10:00')
  assert.equal(result.table.rows[1][3], '10:00–10:20')
  assert.throws(() => evaluate(data, ''), /粘贴/)
})
