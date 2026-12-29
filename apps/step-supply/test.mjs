import { test } from 'node:test'
import assert from 'node:assert/strict'
import app from './index.js'
import { parse, prepare, search, replay, evaluate } from './core.js'
const run = (initial, target, text) => search(initial, target, parse(text))
const show = (path) => path.map((s) => s.id)
test('example diagnoses a blocked print and finds digital fallback', () => {
  const { context, prompt } = prepare(app.example)
  assert.doesNotMatch(prompt, /模拟缺少/)
  const report = evaluate(context, app.demo())
  assert.equal(report.status, 'warn')
  assert.equal(report.metrics[1].value, 2)
  assert.match(report.summary, /S02 → S01 → S04/)
  assert.match(report.summary, /S02 → S05 → S06/)
  assert.ok(report.downloads[0].data.includes('邮件发送电子版'))
})
test('resource is not consumed by a skipped action', () => {
  const steps = parse('S01 | a | 机器 | 纸 | 单据\nS02 | b | - | 纸 | 素描\nS03 | c | - | 纸 | 信')
  const r = replay(['纸'], steps)
  assert.ok(r.stock.has('素描'))
  assert.match(r.rows[0][2], /无来源/)
  assert.match(r.rows[2][2], /S02 消耗/)
  assert.equal(search(['纸'], ['素描', '信'], steps).path, null)
})
test('cycles need an outside input', () => {
  const text = 'S01 | a | 乙 | - | 甲\nS02 | b | 甲 | - | 乙'
  assert.equal(run([], ['乙'], text).path, null)
  assert.deepEqual(show(run(['甲'], ['乙'], text).path), ['S02'])
  assert.match(replay([], parse(text)).rows[1][2], /循环/)
})
test('choose a shorter feasible path regardless of the suggested order', () => {
  const steps = parse('S01 | a | - | X | Y\nS02 | b | Y | - | Z\nS03 | c | X | - | Z')
  assert.deepEqual(show(search(['X'], ['Z'], steps).path), ['S03'])
  assert.deepEqual(show(search(['X', 'Z'], ['Z'], steps).path), [])
  assert.ok(search(['X'], ['Z'], steps, 1).capped)
})
test('two schedules using the same actions have different remaining supplies', () => {
  const plan = 'S01 | a | - | - | X,Y\nS02 | b | - | X | Z'
  assert.deepEqual(show(run(['X'], ['X', 'Y', 'Z'], plan).path), ['S02', 'S01'])
})
test('validate missing scenario, duplicated rows, malformed steps and overlap', () => {
  assert.throws(() => prepare({ ...app.example, remove: '相机' }), /已有清单/)
  assert.throws(() => parse('S01 | a | X | X | Y'), /重叠/)
  assert.throws(() => parse('S01 | a | X | - | Y\nS01 | a | X | - | Y'), /重复/)
  assert.throws(() => parse('请看下文'), /格式/)
  assert.throws(() => parse('S01 | a | - | - | X,X'), /重复/)
  assert.equal(parse('S01 ｜ a ｜ - ｜ - ｜ 纸，笔')[0].make.length, 2)
})
test('simulated missing item is kept local and can be produced later', () => {
  const p = prepare({ goal: '发信', initial: '纸,本地假设', target: '信', remove: '本地假设' })
  assert.equal(p.prompt, prepare({ goal: '发信', initial: '纸,本地假设', target: '信' }).prompt)
  const text = 'S01 | a | - | - | 本地假设\nS02 | b | 本地假设 | 纸 | 信'
  assert.equal(evaluate(p.context, text).status, 'ok')
  assert.equal(evaluate(p.context, 'S01 | a | 打印机 | 纸 | 信').status, 'bad')
})
