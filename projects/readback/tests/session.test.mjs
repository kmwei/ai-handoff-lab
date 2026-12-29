import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { makeProbes, grade, buildPrompt } from '../src/probes.js'
import { splitText } from '../src/documents.js'
import {
  range,
  restore,
  replay,
  snapshot,
  repair,
  sampleIndices,
  counts,
  codePrompt,
  checkDocument,
} from '../src/session.js'
import { htmlReport, comparison } from '../src/share.js'
import { demoOld, demoUnits } from '../src/demo.js'

function demo() {
  const { probes } = makeProbes(demoUnits, { previous: demoOld })
  const ids = probes.map((q) => q.id)
  const reply = probes
    .map((p) => p.id + ' | ' + (p.id === 'Q03' ? '?' : p.previous || p.expected))
    .join('\n')
  return {
    name: 'Private.pdf',
    oldName: 'old.pdf',
    mode: 'text',
    total: 6,
    probes,
    lang: 'zh',
    demo: true,
    rounds: [{ ids, reply }],
  }
}

test('mixed version and withheld document experiment can be independently replayed', () => {
  const read = (name) =>
    readFileSync(new URL('../samples/' + name + '.txt', import.meta.url), 'utf8').trim()
  const current = splitText(read('current')).units,
    previous = splitText(read('previous')).units
  const { probes } = makeProbes(current, { previous })
  assert.equal(buildPrompt(probes), read('questions').replaceAll('\r\n', '\n'))
  const result = grade(probes, read('reply'))
  assert.deepEqual(
    result.rows.map((r) => r.status),
    ['hit', 'old', 'miss', 'hit', 'miss', 'hit'],
  )
  const received = read('received')
  assert.equal(received.includes('247 元'), false)
  assert.equal(received.includes('165 元'), true)
  for (const row of result.rows) assert.equal(received.includes(row.anchor), row.status !== 'miss')
})
test('only explicitly retried rows can change, with old results reproducible', () => {
  const d = demo(),
    first = replay(d, grade)[0]
  const pending = first.rows.filter((row) => row.status !== 'hit')
  assert.deepEqual(counts(first.rows), { hit: 3, old: 2, miss: 1, ambiguous: 0, mismatch: 0 })
  d.rounds.push({
    ids: pending.map((q) => q.id),
    reply: 'Q01 | ?\n' + pending.map((q) => q.id + ' | ' + q.expected).join('\n'),
  })
  const [a, b] = replay(restore(snapshot(d)), grade)
  assert.deepEqual(a, first)
  assert.equal(counts(b.rows).hit, 6)
  assert.equal(b.rows[0].round, 1)
  assert.equal(b.rows[1].round, 2)
  assert.equal(b.extras.length, 1)
})
test('repairs omit all old prices and untouched chunks', () => {
  const rows = replay(demo(), grade)[0].rows
  const message = repair(rows)
  assert.ok(message.includes('128 元') && message.includes('18:30'))
  for (const text of ['16:00', '98 元', '海风市集', '贝壳雕塑']) assert.ok(!message.includes(text))
  assert.equal(repair(rows.filter((r) => r.status === 'hit')), '')
  const visual = comparison(rows.find((r) => r.status === 'old'))
  assert.ok(visual.current.includes('<ins>') && visual.old.includes('<ins>'))
})
test('hidden report avoids leaking file names, prompt, old and new fragments', () => {
  const r = demo()
  r.name = '</b><script>oops()</script>'
  r.rounds[0].reply += '\nQ01 | <img src="test" onerror="x()">'
  const history = replay(r, grade)
  const anon = htmlReport(r, history)
  const rich = htmlReport(r, history, true)
  for (const secret of ['oops()', 'old.pdf', '128 元', '98 元', 'img src=', '海风市集']) {
    assert.ok(!anon.includes(secret))
    assert.ok(rich.includes(secret))
  }
  assert.doesNotMatch(rich, /<img|<script/i)
  assert.ok(rich.includes('&lt;script&gt;'))
})
test('PDF code questions and default reports do not disclose test codes', () => {
  const probes = ['image', 'text'].map((channel, i) => ({
    id: 'Q0' + (i + 1),
    channel,
    mode: 'code',
    index: 4,
    anchor: '',
    previous: '',
    excerpt: '',
    label: 'pdf',
    expected: i ? 'JH3KQE' : 'F7GRPS',
  }))
  const p = codePrompt(probes)
  assert.ok(!p.includes('JH3KQE') && !p.includes('F7GRPS'))
  const run = restore(
    snapshot({ ...demo(), probes, mode: 'code', rounds: [{ ids: ['Q01', 'Q02'], reply: 'Q02 | JH3KQE' }] }),
  )
  const report = htmlReport(run, replay(run, grade))
  assert.ok(report.includes('图片码命中 0 / 1') && report.includes('文字码命中 1 / 1'))
  assert.ok(!report.includes('JH3KQE'))
})
test('range and page selection is distinct, bounded and deterministic', () => {
  assert.equal(range(' ', 7), null)
  assert.deepEqual(range('2,3-5、2 7', 7), [1, 2, 3, 4, 6])
  assert.deepEqual(sampleIndices(101, null, 3), [0, 50, 100])
  assert.deepEqual(sampleIndices(101, [2, 29], 6), [2, 29])
  for (const bad of ['4-3', '-2', '0', '1/2', '2-1000000', '1.5', '1,,x'])
    assert.throws(() => range(bad, 5))
  assert.throws(() => checkDocument({ units: [] }))
  assert.throws(() => checkDocument({ units: [{ label: 'a', text: 'a'.repeat(2_000_001) }] }))
})
test('invalid resume files are rejected, calculated results are never imported', () => {
  for (const mutation of [
    (d) => {
      d.probes[0].id = 'x'
    },
    (d) => {
      d.probes[0].id = ['Q01']
    },
    (d) => {
      d.probes.push(d.probes[0])
    },
    (d) => {
      d.rounds[0].ids.pop()
    },
    (d) => {
      d.rounds[0].reply = ''
    },
    (d) => {
      d.probes[0].index = 700
    },
    (d) => {
      d.rounds.push({ ids: ['Q04', 'Q04'], reply: 'wrong' })
    },
    (d) => {
      d.probes[0].expected = ''
    },
    (d) => {
      d.probes[0].mode = 'code'
    },
  ]) {
    const data = JSON.parse(snapshot(demo()))
    mutation(data)
    assert.throws(() => restore(JSON.stringify(data)))
  }
  const d = demo()
  d.unitBody = 'SHOULD_NOT_BE_EXPORTED'
  d.probes[2].status = 'hit'
  assert.ok(!snapshot(d).includes('SHOULD_NOT_BE_EXPORTED'))
  assert.equal(replay(restore(snapshot(d)), grade)[0].rows[2].status, 'miss')
})
