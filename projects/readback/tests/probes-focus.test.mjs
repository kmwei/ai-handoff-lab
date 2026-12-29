import test from 'node:test'
import assert from 'node:assert/strict'
import { buildPrompt, grade, makeProbes } from '../src/probes.js'
import { demoOld, demoUnits } from '../src/demo.js'

const section = (text) => ({ text, label: 'private label' })
const clean = (text) => text.toLowerCase().replace(/\s+/gu, '')

function verify(units, focus, options = {}) {
  const { probes, skipped } = makeProbes(units, { ...options, focus })
  const selected = probes.filter((p) => p.focus)
  assert.equal(selected.length, 1)
  const question = selected[0]
  assert.ok(clean(question.expected).includes(clean(focus)))
  assert.ok(!skipped.some((s) => s.index === question.index))
  assert.ok(
    units[question.index].text
      .slice(units[question.index].text.indexOf(question.anchor) + question.anchor.length)
      .trimStart()
      .startsWith(question.expected),
  )
  assert.equal(
    grade(probes, question.id + ' | ' + question.expected).rows.find((row) => row.focus)?.status,
    'hit',
  )
  for (const lang of ['zh', 'en']) {
    const prompt = buildPrompt(probes, lang)
    assert.ok(!clean(prompt).includes(clean(focus)), prompt)
    assert.doesNotMatch(prompt, /private label/)
    for (const p of probes) {
      assert.ok(!clean(prompt).includes(clean(p.expected)))
      assert.ok(!clean(p.anchor).includes(clean(focus)))
    }
  }
  return { question, probes }
}

test('focus covers price, conditions and names even when another change ranks higher', () => {
  const options = { previous: demoOld }
  const { question, probes } = verify(demoUnits, '128元', options)
  assert.ok(question.previous.startsWith('98 元'))
  assert.equal(probes.length, 6)
  assert.equal(verify(demoUnits, '18:30', options).question.index, 3)
  for (const focus of ['白鹭湾北岸草坪', '灯塔旁的木屋', '六月十五日', '海风市集']) {
    const result = verify(demoUnits, focus, { previous: demoOld, limit: 1 })
    assert.equal(result.probes.length, 1)
  }
  assert.deepEqual(makeProbes(demoUnits, options), makeProbes(demoUnits, { ...options, focus: '  ' }))
})

test('focus handles English names, complete numbers, identifiers, units and date values', () => {
  for (const [text, focus] of [
    ['Payment must be made to North Beach Studio before sunrise.', 'North Beach Studio'],
    ['The final allocation changes to 128 kg.', '128kg'],
    ['The minimum quantity per package is 128kg.', '128'],
    ['预计于本周完成的最终货物编号为 LZ-716，请签收。', 'LZ-716'],
    ['每人报名费为 20 元。', '20'],
    ['活动结束前统一付款 40 元。', '40'],
    ['The effective date will be 2028-01-09 unless otherwise agreed.', '2028-01-09'],
    ['调整后的材料押金为 1,128.30 元。', '1,128.30元'],
    ['The exact room temperature is -12.5 °C on arrival.', '-12.5 °C'],
    ['The reference sample name is AbCdEfGhIjKlMnOpQr.', 'AbCdEfGhIjKlMnOpQr'],
  ])
    verify([section(text)], focus)
})

test('a focused amount must not be a substring of a different number or identifier', () => {
  for (const value of [
    '1280',
    '1128',
    '1,128',
    '128.00',
    '128.5',
    '-128',
    'LZ-128',
    '128-ABC',
    'CX128T',
    '128X',
    '128:30',
  ]) {
    assert.throws(
      () => makeProbes([section('最终确认的项目费用为 ' + value + ' 元。')], { focus: '128' }),
      /没有找到/,
    )
  }
  const source = [section('最终确认的项目费用为 1280 元。'), section('当天入场票价为 128 元。')]
  assert.equal(verify(source, '128').question.index, 1)
  assert.throws(() => makeProbes(source, { focus: '128', include: [0] }), /所选范围/)
  assert.throws(
    () => makeProbes([section('The project code is AB-5567.')], { focus: 'ab-5567' }),
    /没有找到/,
  )
  assert.throws(
    () => makeProbes([section('The project code is AB-5567.')], { focus: 'AB-556' }),
    /没有找到/,
  )
})

test('impossible, ambiguous and unsafe focus requests never silently downgrade to ordinary questions', () => {
  const twin = section('每人付款金额为 128 元，需到场核销。')
  for (const [source, focus, options] of [
    [[], '128'],
    [[section('128 元是目前报名费用。')], '128'],
    [[twin, twin], '128'],
    [demoUnits, '不存在的地区'],
    [[twin], '128', { limit: 0 }],
    [[twin], '128', { include: [] }],
    [[twin], '1234567890123456789'],
    [[twin], 'Q01'],
    [[twin], '??'],
  ])
    assert.throws(() => makeProbes(source, { ...options, focus }), /必查内容/)
})

test('repeated focus with a unique anchor works while contamination in other anchors is excluded', () => {
  const source = [
    section('128 元是目前建议的单日收费。'),
    section('128 元收费标准下的退款时间为本周五。'),
    section('特别说明中成人每日入场费为 128 元，儿童免费。'),
    section('本次活动的游客集散中心设在白桦湿地入口处。'),
  ]
  for (let seed = 1; seed < 12; seed++) {
    const { question, probes } = verify(source, '128', { seed })
    assert.equal(question.index, 2)
    assert.ok(probes.length >= 2)
  }
})
