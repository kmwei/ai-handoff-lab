import test from 'node:test'
import assert from 'node:assert/strict'
import { grade } from '../src/probes.js'

const Q = (expected, previous = '', id = 'Q01') => ({
  id,
  expected,
  previous,
  anchor: '',
  index: 0,
  label: 'A',
  excerpt: '',
})
const first = (p, text) => grade([p], text).rows[0].status
const status = (p, value) => first(p, p.id + ' | ' + value)
const price = Q('128 元，儿童免票。', '98 元，儿童免票。')
const date = Q('2027-05-16', '2027-05-15', 'Q02')
const code = { ...Q('AC3D8Z', '', 'Q03'), mode: 'code', channel: 'image' }

test('Chinese, English, markdown and tabular layouts preserve IDs and assign misses', () => {
  for (const text of [
    'Q01 | 128 元，儿童免票。',
    'Q1: 128元，儿童免票',
    'q01：128元, 儿童免票。',
    '问题1｜128 元，儿童免票',
    '第1题：128 元，儿童免票',
    '1) Q01: “128元，儿童免票”',
    '【Q01】 128元，儿童免票',
    '> Q01 | 128元，儿童免票',
    '- **Q01**: 128元，儿童免票',
    '- **Q01:** 128元，儿童免票',
    '**Q01** | **128 元**，儿童免票。',
    '* Q01 | \x60128元，儿童免票\x60',
    '1. 128元，儿童免票',
    '| 题号 | 答案 |\n| --- | --- |\n| Q01 | 128 元，儿童免票。 |',
    '\x60\x60\x60text\nQ01 | 128 元，儿童免票\n\x60\x60\x60',
    'Q01 | “128元，儿童免票”。',
  ])
    assert.equal(first(price, text), 'hit', text)
  for (const value of ['', '？', '?', '找不到', '未找到', 'Unknown', 'Not found']) {
    assert.equal(status(price, value), 'miss', value)
  }
  const report = grade(
    [price, date, code],
    'Q03 | AC3D8Z\r\nQ01 | 98 元，儿童免票\r\nQ07 | x\nNote from the model',
  )
  assert.deepEqual(
    report.rows.map((row) => row.status),
    ['old', 'miss', 'hit'],
  )
  assert.ok(report.extras.some((value) => value.includes('Q07')))
  assert.ok(report.extras.every((value) => typeof value === 'string'))
  assert.equal(report.rows[2].channel, 'image')
  assert.equal(report.rows[1].actual, '')
  assert.ok(report.rows.every((row) => row.reason))
  assert.equal(first(price, '128 元，儿童免票'), 'miss')
  assert.equal(first(price, null), 'miss')
})

test('JSON answers are recognized without discarding duplicate IDs', () => {
  const ok = [
    '{"Q01":"128 元，儿童免票","Q02":"2027-05-15"}',
    '[{"id":"Q01","answer":"128 元，儿童免票"},{"question":"Q02","text":"2027-05-15"}]',
    '{"answers":[{"id":1,"response":"128 元，儿童免票"},{"id":"Q2","actual":"2027-05-15"}]}',
    '\x60\x60\x60json\n{"Q01":"128 元，儿童免票","Q02":"2027-05-15"}\n\x60\x60\x60',
  ]
  for (const text of ok)
    assert.deepEqual(
      grade([price, date], text).rows.map((row) => row.status),
      ['hit', 'old'],
    )
  for (const text of [
    '{"Q01":"98 元，儿童免票","Q01":"128 元，儿童免票"}',
    '{"Q01":"128 元，儿童免票","Q\\u0030\\u0031":"128 元，儿童免票"}',
    '[{"id":"Q01","answer":"128 元，儿童免票"},{"id":"Q1","answer":"128 元，儿童免票"}]',
    '{"Q01":["98 元，儿童免票","128 元，儿童免票"]}',
    '{"id":"Q01","answer":"98 元，儿童免票","answer":"128 元，儿童免票"}',
    '{"id":"Q01","answer":"128 元，儿童免票","actual":"98 元，儿童免票"}',
  ])
    assert.equal(first(price, text), 'ambiguous', text)
  for (const malformed of [
    '[]',
    '{"x":2345}',
    '{',
    '[null]',
    '{"Q01":null}',
    '{"id":{"toString":null}}',
    'not JSON',
  ]) {
    assert.notEqual(first(price, malformed), 'hit', malformed)
  }
})

test('no credit for mixed, duplicate, shortened or contradictory answers', () => {
  for (const value of [
    '128 元，儿童免票 或 98 元，儿童免票',
    '98 元，儿童免票。 / 128 元，儿童免票。',
    '128 元，儿童免票。\nQ01 | 128 元，儿童免票。',
    '128 元，儿童免票。\nQ01 | ?',
    '128 元，儿童免票。\n98 元，儿童免票。',
    '128 元，儿童免票。\n或者另加费用',
    '128 元，儿童免票。128 元，儿童免票。',
    '128 元，儿童免票。 Q02 | 2015',
    '128 元，儿童免',
    '128 元',
  ])
    assert.equal(status(price, value), 'ambiguous', value)
  assert.equal(status(price, '98 元，儿童免票'), 'old')
  assert.equal(status(price, '128 元，儿童半票'), 'mismatch')
  assert.equal(status(price, '可能是128 元，儿童免票'), 'mismatch')
  assert.notEqual(status(price, '128 元，儿童免票，另收手续费。'), 'hit')
  assert.notEqual(status(price, '~~128 元，儿童免票。~~'), 'hit')
  assert.notEqual(status(price, '128 元，儿童免票。\nQ1 | 98 元，儿童免票。'), 'hit')
})

test('signs, decimals, units, currency, conditions, dates and numbers stay distinct', () => {
  for (const [expected, incorrect] of [
    ['-12.50 °C', ['12.50 °C', '+12.50 °C', '-1250 °C', '-12.50 °F', '- 1 2.50 °C']],
    ['2027-05-16', ['2027-05-15', '2027/05/16', '2027-05-160', '20270516', '2027-05']],
    ['18:30', ['1830', '18:03', '18:300', '18:30 19:30']],
    ['1,200.00 USD', ['1.200,00 USD', '1,200.00 EUR', '1,200.000 USD']],
    ['12 mg', ['-12 mg', '12 g', '12 MG', '12 kg', '1 2 mg', '12 mg/kg', '12 mg plus 3 mg']],
    ['25%', ['25', '25‰', '25.0%', '25%–60%', '-25%']],
    ['单价为¥88', ['单价为$88', '单价为88', '单价为¥888']],
    ['x ≥ 5', ['x > 5', 'x ≤ 5', 'x = 5', 'x ≥ -5']],
    ['未成年人不得入内。', ['未成年人得入内。', '未成年人可入内。']],
    ['do not ship', ['do ship', 'do notship', 'do NOT ship']],
  ]) {
    const p = Q(expected)
    assert.equal(status(p, expected), 'hit')
    for (const value of incorrect) assert.notEqual(status(p, value), 'hit', expected + ' / ' + value)
  }
  assert.equal(status(Q('12 mg'), '12mg'), 'hit')
  assert.equal(status(Q('-12.50 °C'), '- 12.50 °C'), 'hit')
  assert.notEqual(first(Q('12 mg'), 'Q01 - 12 mg'), 'hit')
  assert.equal(status(Q('Up to 10 items.'), 'Up   to 10   items'), 'hit')
  assert.equal(status(Q('1100', '110'), '110'), 'old')
  assert.equal(status(Q('1100', '110'), '1100'), 'hit')
  assert.equal(status(Q('110', '1100'), '1100'), 'old')
  assert.equal(status(Q('110', '1100'), '110'), 'hit')
})

test('six-character code grading requires an exact full uppercase code', () => {
  for (const value of ['AC3D8Z', '\x60AC3D8Z\x60', '**AC3D8Z**', '  AC3D8Z  '])
    assert.equal(status(code, value), 'hit')
  for (const value of [
    'AC3D8',
    'ac3d8z',
    'ＡＣ３Ｄ８Ｚ',
    'AC 3D8Z',
    'AC3D8Z0',
    '1AC3D8Z',
    'AC3D8Z.',
    'Code AC3D8Z',
    'AC3D8Z / ZZZZZZ',
    'AC3D8Z\nQ03 | AC3D8Z',
    'AC3D8Z\nAC3D8Z',
    'AC3D8Z\nZZZZZZ',
  ]) {
    assert.notEqual(status(code, value), 'hit', value)
  }
  assert.equal(first(code, '{"Q03":"AC3D8Z"}'), 'hit')
  assert.equal(first({ ...code, expected: '123456' }, '{"Q03":123456}'), 'ambiguous')
  assert.equal(status(code, '?'), 'miss')
  assert.equal(status(code, 'AC3D8Y'), 'mismatch')
})

test('large unknown replies and malformed lists remain bounded', () => {
  const result = grade([price], 'Q999 | x\n'.repeat(15000))
  assert.equal(result.rows[0].status, 'miss')
  assert.ok(result.extras.length <= 32)
  assert.equal(first(price, 'Q01 | ' + 'x'.repeat(150000)), 'mismatch')
})
