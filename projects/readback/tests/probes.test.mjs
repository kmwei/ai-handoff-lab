import test from 'node:test'
import assert from 'node:assert/strict'
import { buildPrompt, grade, makeProbes } from '../src/probes.js'
import { demoUnits, demoOld } from '../src/demo.js'

const units = (...texts) => texts.map((text, i) => ({ label: 'Section ' + (i + 1), text }))
const answer = (probes, get = (p) => p.expected) => probes.map((p) => p.id + ' | ' + get(p)).join('\n')
const statuses = (probes, text) => grade(probes, text).rows.map((r) => r.status)
const compact = (text) => text.replace(/\s+/gu, '').toLowerCase()

function validate(source, probes) {
  const corpus = source.map((u) => compact(u.text)).join('\0')
  for (const [i, p] of probes.entries()) {
    assert.equal(p.id, 'Q' + String(i + 1).padStart(2, '0'))
    assert.equal(source[p.index].label, p.label)
    assert.ok(p.anchor && p.expected && p.excerpt)
    assert.equal(corpus.split(compact(p.anchor)).length, 2)
    const original = source[p.index].text
    assert.ok(original.includes(p.excerpt))
    assert.ok(
      original
        .slice(original.indexOf(p.anchor) + p.anchor.length)
        .trimStart()
        .startsWith(p.expected),
    )
    assert.ok(p.excerpt.includes(p.expected))
    assert.ok(p.excerpt.includes(p.anchor))
    for (const lang of ['zh', 'en']) {
      const prompt = buildPrompt(probes, lang)
      assert.ok(prompt.includes(p.id))
      assert.ok(prompt.includes(JSON.stringify(p.anchor)))
      for (const hidden of [p.expected, p.previous].filter(Boolean)) {
        assert.ok(!compact(prompt).includes(compact(hidden)), 'prompt leaks ' + hidden)
      }
    }
  }
  assert.deepEqual(
    statuses(probes, answer(probes)),
    probes.map(() => 'hit'),
  )
  assert.deepEqual(
    statuses(
      probes,
      answer(probes, (p) => p.previous || '?'),
    ),
    probes.map((p) => (p.previous ? 'old' : 'miss')),
  )
}

test('demo has distinct probes per section and detects both material revisions', () => {
  const { probes, skipped } = makeProbes(demoUnits, { previous: demoOld })
  assert.deepEqual(skipped, [])
  assert.deepEqual(
    probes.map((x) => x.index),
    [0, 1, 2, 3, 4, 5],
  )
  assert.deepEqual(
    probes.filter((p) => p.previous).map((p) => p.index),
    [1, 3],
  )
  assert.match(probes[1].expected, /^128 元/)
  assert.match(probes[1].previous, /^98 元/)
  assert.match(probes[3].expected, /^18:30/)
  assert.match(probes[3].previous, /^16:00/)
  validate(demoUnits, probes)
  for (const lang of ['zh', 'en']) {
    const prompt = buildPrompt(probes, lang)
    assert.doesNotMatch(prompt, /128|98|18:30|16:00|开市安排/)
    assert.match(prompt, /\?/)
  }
})

test('old alignment survives reordered, inserted and removed sections and a changed label', () => {
  const before = units(
    '本次活动地点为青年中心礼堂。',
    '最高退款金额为 689.25 元，请出示原始凭据。',
    '取消的旧版说明。',
  )
  const after = units(
    '新插入的段落只在本期出现。',
    '本次活动地点为青年中心礼堂。',
    '最高退款金额为 968.45 元，请出示原始凭据。',
  )
  const { probes } = makeProbes(after, { previous: before, limit: 1 })
  assert.equal(probes[0].index, 2)
  assert.match(probes[0].expected, /^968\.45 元/)
  assert.match(probes[0].previous, /^689\.25 元/)
  validate(after, probes)
  const { probes: unchanged } = makeProbes(before.slice().reverse(), { previous: before })
  assert.ok(unchanged.every((p) => !p.previous))
})

test('specific short spans, symbols, date and money survive extraction', () => {
  for (const [current, old, value] of [
    ['本期回款截止日为 2026-11-03。', '本期回款截止日为 2026-11-01。', '2026-11-03'],
    ['每位成人门票价格为1,500.00元（含税）。', '每位成人门票价格为2,650.00元（含税）。', '1,500.00元'],
    [
      '设备限温不得低于 -10.5 °C，开机后必须等待三分钟。',
      '设备限温不得低于 10.5 °C，开机后必须等待三分钟。',
      '-10.5 °C',
    ],
    ['最低折扣为 25% 后续订单另算', '最低折扣为 30% 后续订单另算', '25%'],
    [
      '活动日期改为四月二十四日星期四，地点在北岸村。',
      '活动日期改为四月二十二日星期二，地点在北岸村。',
      '四月二十四日',
    ],
    ['接待区域为长江北岸。', '接待区域为长江南岸。', '长江北岸'],
    ['登记表\n最终价格为\n200元。', '登记表\n最终价格为\n300元。', '200元'],
    [
      'The invoice is due on September 15, 2026 at midnight.',
      'The invoice is due on April 15, 2026 at midnight.',
      'September 15, 2026',
    ],
    [
      'Entry requires a security deposit of $129.95 before arrival.',
      'Entry requires a security deposit of $99.95 before arrival.',
      '$129.95',
    ],
    ['Due: $150.00.', 'Due: $100.00.', '$150.00'],
    ['项目预算：1200元。', '项目预算：3000元。', '1200元'],
  ]) {
    const source = units(current)
    const { probes } = makeProbes(source, { previous: units(old), limit: 1 })
    assert.ok(probes[0]?.expected.includes(value), JSON.stringify(probes))
    assert.ok(probes[0].previous)
    validate(source, probes)
  }
})

test('missing, duplicate, malformed, non-locatable or excluded inputs are handled conservatively', () => {
  assert.deepEqual(makeProbes([]), { probes: [], skipped: [] })
  assert.deepEqual(makeProbes(null), { probes: [], skipped: [] })
  assert.equal(buildPrompt([]), '')
  const repeated = '同一个模板内容，客服热线为 8888 号，请妥善保存。'
  const source = [
    null,
    {},
    { text: 1234 },
    ...units('   \n', '短', repeated, repeated, '\0'.repeat(40), '-----', 'x'.repeat(1000)),
  ]
  const { probes, skipped } = makeProbes(source)
  assert.deepEqual(probes, [])
  assert.equal(skipped.length, source.length)
  assert.ok(skipped.every((entry, i) => entry.index === i && entry.reason))
  assert.equal(makeProbes(units(repeated, repeated), { include: [0] }).probes.length, 0)
  assert.equal(makeProbes(demoUnits, { include: [] }).probes.length, 0)
  assert.equal(makeProbes(demoUnits, { limit: 0 }).probes.length, 0)
  const subset = makeProbes(demoUnits, { include: [3, 3, -1, 500] })
  assert.ok(subset.probes.length && subset.probes.every((p) => p.index === 3))
})

test('seeded selection spreads probes across a long document and does not mutate the input', () => {
  const pages = Array.from({ length: 45 }, (_, i) =>
    Object.freeze({
      label: '第' + i + '页',
      text: '第' + (i + 1000) + '号专线公告，乘车费用为' + (i + 501) + '元。请凭预约号码出示车票。',
    }),
  )
  Object.freeze(pages)
  const result = makeProbes(pages, { seed: 90210 })
  assert.deepEqual(result, makeProbes(pages, { seed: 90210 }))
  const { probes } = result
  assert.equal(probes.length, 6)
  assert.ok(probes[0].index < 10 && probes.at(-1).index > 34)
  assert.ok(probes.some((p) => p.index >= 15 && p.index <= 29))
  assert.ok(makeProbes(pages, { limit: 500 }).probes.length <= 16)
  validate(pages, probes)
  const single = units(demoUnits.map((u) => u.text).join('\n'))
  const combined = makeProbes(single)
  assert.ok(combined.probes.length >= 4)
  validate(single, combined.probes)
})

test('an anchor cannot reveal another answer or expose private metadata', () => {
  const source = units(
    '最终交付地点为安全中心北门。',
    '安全中心北门的专用门禁码为 98552。',
    '户外交流活动日期为 2027-08-15。',
  )
  for (const u of source) u.label = 'private name 98552'
  for (let seed = 0; seed < 15; seed++) {
    const { probes } = makeProbes(source, { seed })
    assert.ok(probes.length >= 2)
    assert.doesNotMatch(buildPrompt(probes), /private name/)
    validate(source, probes)
  }
})

test('a slightly longer quote is accepted only when the continuation is also exact', () => {
  const { probes } = makeProbes(demoUnits, { previous: demoOld })
  for (const p of probes) {
    for (const [reference, text, status] of [
      [p.expected, p.excerpt, 'hit'],
      [p.previous, p.previousExcerpt, 'old'],
    ]) {
      if (!reference) continue
      const citation = text.slice(text.indexOf(reference), text.indexOf(reference) + 36)
      assert.deepEqual(statuses([p], p.id + ' | ' + citation), [status])
      assert.notEqual(statuses([p], p.id + ' | ' + citation + '另外加收八百元。')[0], 'hit')
    }
  }
})

test('a PDF layout break inside a 36-character answer keeps the exact continuation verifiable', () => {
  const source = units(
    '白桦湿地公园春季开放通告。观鸟木栈道于四月十九日上午九点开始接待访客，单日上限\n为七百人。游客可在东门借用望远镜，闭园前记得归还。',
    '儿童图书交换会安排。前往风车小屋的读者请携带两册闲置绘本，每位登记者可以选\n择三张插画明信片。场内提供铅笔和彩纸，方便大家制作读书卡。',
    '',
    '港口渡船临时改线告示。白帆号将于本周六上午八时十五分从旧码头出发，沿南岸绕行\n两座灯塔。乘客请提前十二分钟在红色顶棚下排队检票。',
    '蓝莓采摘园亲子活动说明。六月十二日入园后向工作人员领取竹篮和遮阳帽，下午四点\n统一在木屋称重。每个家庭凭门票可免费带走两斤新鲜果实。',
  )
  const { probes } = makeProbes(source)
  assert.equal(probes.length, 6)
  const copy = (p) => source[p.index].text.split(p.anchor)[1].replace(/\s+/gu, '').slice(0, 36)
  const crossed = probes.filter((p) => source[p.index].text.split(p.anchor)[1].slice(0, 36).includes('\n'))
  assert.ok(crossed.length > 0)
  assert.deepEqual(
    statuses(probes, answer(probes, copy)),
    probes.map(() => 'hit'),
  )
  for (const p of crossed)
    assert.notEqual(
      statuses(
        [p],
        answer([p], (q) => copy(q).slice(0, -2) + '错字'),
      )[0],
      'hit',
    )
})

test('verified continuation across units stays out of prompts and repair excerpts', () => {
  const source = units(
    '本期领取时间为 18:30 整。',
    '先检查蓝色回执。',
    '请仔细确认车票上的姓名和编号。' + '其余信息请在到达后核对。'.repeat(8),
  )
  const before = units(
    '旧版多一段目录。',
    '本期领取时间为 16:00 整。',
    '先检查黄色回执。',
    '需要携带本人的证件和预约单。' + '其余材料请提前准备。'.repeat(8),
  )
  const { probes } = makeProbes(source, { previous: before, include: [0], limit: 1 })
  const [p] = probes
  const currentCopy = source
    .map((u) => u.text)
    .join('')
    .split(p.anchor)[1]
    .trim()
    .slice(0, 36)
  const previousCopy = before
    .map((u) => u.text)
    .join('')
    .split(p.anchor)[1]
    .trim()
    .slice(0, 36)
  assert.ok(p.tail.length <= 80 && p.previousTail.length <= 80)
  assert.match(p.tail, /^先检查蓝色回执/)
  assert.match(p.previousTail, /^先检查黄色回执/)
  assert.doesNotMatch(p.excerpt + p.previousExcerpt + buildPrompt(probes), /回执|车票|证件/)
  assert.deepEqual(statuses(probes, p.id + ' | ' + currentCopy), ['hit'])
  assert.deepEqual(statuses(probes, p.id + ' | ' + previousCopy), ['old'])
  for (const wrong of [
    currentCopy.replace('蓝色', '黄色'),
    currentCopy.slice(0, -1) + '错',
    currentCopy + '这句是编造的。',
    p.expected + p.tail.replaceAll('\n', '') + '额外内容。',
  ])
    assert.notEqual(statuses(probes, p.id + ' | ' + wrong)[0], 'hit', wrong)
  assert.notEqual(statuses(probes, p.id + ' | ' + previousCopy.replace('黄色', '蓝色'))[0], 'old')
  const noTail = [{ ...p, tail: undefined, previousTail: undefined }]
  assert.equal(buildPrompt(noTail), buildPrompt(probes))
  assert.notEqual(statuses(noTail, p.id + ' | ' + currentCopy)[0], 'hit')
})

test('continuations respect English words, numeric boundaries and intervening empty pages', () => {
  const probeFor = (source) => makeProbes(units(...source), { include: [0], limit: 1 }).probes[0]
  const english = probeFor(['The starting deposit is USD 125.', 'Save the receipt for the final visit.'])
  assert.deepEqual(statuses([english], english.id + ' | ' + english.expected + ' Save the receipt'), [
    'hit',
  ])
  const numeric = probeFor(['新的预算上限为 128', '0 元不能用于其他项目。'])
  assert.notEqual(statuses([numeric], numeric.id + ' | 1280 元不能用于其他项目。')[0], 'hit')
  const gap = probeFor(['最终办理期限为 18:30。', '', '第二天正常开放。'])
  assert.equal(gap.tail, undefined)
  assert.notEqual(statuses([gap], gap.id + ' | ' + gap.expected + '第二天正常开放。')[0], 'hit')
})

test(
  '300 pages of repeated boilerplate, one revised amount and roughly two million characters',
  { timeout: 20000 },
  (t) => {
    const source = Array.from({ length: 300 }, (_, i) => ({
      label: '第' + i + '页',
      text: (
        '通知第' +
        i +
        '页。出发时间和费用为' +
        (500 + i) +
        '元每人。' +
        '表单号：00001，付款要求为 789.30 元。'.repeat(320)
      ).slice(0, 6666),
    }))
    const previous = source.map((u, i) => (i !== 80 ? u : { ...u, text: u.text.replace('580元', '505元') }))
    const start = performance.now()
    const { probes } = makeProbes(source, { previous })
    t.diagnostic('Two 1,999,800 character documents in ' + Math.round(performance.now() - start) + ' ms')
    assert.equal(probes.length, 6)
    const changed = probes.find((p) => p.index === 80)
    assert.match(changed.expected, /^580元/)
    assert.match(changed.previous, /^505元/)
    assert.deepEqual(
      statuses(probes, answer(probes)),
      probes.map(() => 'hit'),
    )
  },
)
