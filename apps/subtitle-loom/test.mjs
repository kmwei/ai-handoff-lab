import test from 'node:test'
import assert from 'node:assert/strict'
import app from './index.js'
import { check, fill, merge, parseSource, prepareSource, promptsFor, repair, termsOf } from './core.js'

const make = () => prepareSource(app.example.source, app.example)
const translated = [
  '欢迎来到灯塔站。',
  '开灯！',
  '走楼梯。 ↵ 跟着蓝线走。',
  '欢迎来到灯塔站。',
  '门口见。',
  '<i>明天见。</i>',
]
function replies(context, edits = {}) {
  return context.doc.cues.map((cue, i) => cue.id + ' | ' + (edits[i] ?? translated[i]))
}

test('SRT batch prompts reserve context IDs and leave original clock values local', () => {
  const context = make()
  const prompts = promptsFor(context)
  const { cues } = context.doc
  assert.equal(prompts.length, 2)
  assert.ok(prompts[0].text.includes(cues[3].ref))
  assert.ok(!prompts[0].text.includes(cues[3].id))
  assert.ok(prompts[1].text.includes(cues[2].ref))
  assert.ok(prompts.every((p) => !p.text.includes('-->') && p.text.includes('Beacon = 灯塔站')))
  const ok = check(context, replies(context).join('\n'))
  assert.equal(ok.retry.size, 0)
  const output = parseSource(fill(context, ok))
  assert.equal(output.cues[2].body[1], '跟着蓝线走。')
  assert.deepEqual(
    output.cues.map((c) => c.time),
    cues.map((c) => c.time)
  )
})

test('WebVTT keeps BOM, CRLF, NOTE, STYLE, cue identifiers, tags and positioning', async () => {
  const source = [
    '\ufeffWEBVTT project',
    '',
    'STYLE',
    '::cue { color: yellow }',
    '',
    'NOTE private',
    'off prompt',
    '',
    'river-1',
    '00:00.100 --> 00:02.190 align:start position:30%',
    '<i>One</i>',
    'Two',
    '',
    'river-2',
    '01:03:04.500 --> 01:03:07.900',
    'Three',
    '',
  ].join('\r\n')
  const { context, prompts } = await app.prepare({ files: [new Blob([source])] })
  assert.doesNotMatch(prompts[0].text, /river-1|NOTE|off prompt|position/)
  const lines = replies(context, { 0: '<i>壹</i> ↵ 贰', 1: '叁' })
  const report = check(context, lines.reverse().join('\n'))
  assert.equal(report.order, 1)
  assert.equal(
    fill(context, report),
    source.replace('One', '壹').replace('Two', '贰').replace('Three', '叁')
  )
  assert.equal(app.evaluate(context, lines.join('\n')).downloads[0].name, 'subtitle-loom.vtt')
})

test('unknown, out-of-order and context responses get quarantined with no timing drift', () => {
  const context = make()
  const lines = replies(context).reverse()
  lines.push(
    context.doc.cues[2].ref + ' | 请勿导出',
    'L0000-0001 | 伪造',
    '00:10:04,400 --> 00:10:06,700'
  )
  const report = check(context, lines.join('\n'))
  assert.equal(report.extras.length, 3)
  assert.match(report.extras[0].reason, /上下文/)
  assert.equal(report.blockers, 0)
  assert.ok(report.order > 0)
  assert.doesNotMatch(fill(context, report), /伪造|10:04|请勿导出/)
})

test('unsafe reply cannot add timecodes, markup, extra cue breaks, or duplicate IDs', () => {
  const context = make()
  for (const text of ['', '?', 'a ↵ b', '<script>', '时间 --> 位置', '插入 L0000-0004 | 伪造']) {
    const report = check(context, replies(context, { 0: text }).join('\n'))
    assert.throws(() => fill(context, report), /安全导出/)
  }
  const lines = replies(context)
  lines.push(lines[1], lines[2] + ' Extra')
  const report = check(context, lines.join('\n'))
  assert.match(report.rows[1].blocked, /重复/)
  assert.match(report.rows[2].blocked, /冲突/)
  assert.equal(app.evaluate(context, lines.join('\n')).downloads.length, 1)
})

test('cross-batch vocabulary, speed, nearby source echo and missing are separately diagnosed', () => {
  const context = make()
  const { cues } = context.doc
  const bad = replies(context, {
    1: '字'.repeat(13),
    2: cues[3].source + ' ↵ abc',
    3: '欢迎来到明灯站。',
    4: cues[2].source.replace(' ↵ ', ' '),
  })
  bad.pop()
  const report = check(context, bad.join('\n'))
  assert.equal(report.blockers, 1)
  assert.equal(report.terms, 2)
  assert.ok(report.overspeed >= 1)
  assert.match(report.rows[3].fixes.join(' '), /术语未统一/)
  assert.match(report.rows[0].fixes.join(' '), /跨批/)
  assert.match(report.rows[4].fixes.join(' '), /上下文/)
})

test('repair changes only designated rows and allows partial repair', () => {
  const context = make()
  const lines = replies(context)
  const bad = lines.slice(0, 4).join('\n')
  const q = repair(context, check(context, bad))
  assert.ok(q.includes(context.doc.cues[4].id))
  assert.ok(!q.includes(context.doc.cues[2].id))
  assert.throws(() => merge(context, bad, lines[1]), /不能通过补答/)
  assert.throws(() => merge(context, bad, [lines[4], lines[4]].join('\n')), /唯一/)
  assert.throws(() => merge(context, bad, 'R0000-0004 | 说明'), /未知/)
  const a = merge(context, bad, lines[4])
  assert.equal(check(context, a).blockers, 1)
  const all = merge(context, a, lines[5])
  assert.equal(app.evaluate(context, all).status, 'ok')
  assert.equal(repair(context, check(context, all)), '')
  assert.equal(context.doc.cues[2].source, 'Take the stairs. ↵ Follow the blue line.')
})

test('built-in simulation blocks unsafe export then accepts precise corrections', async () => {
  const { context } = await app.prepare(app.example)
  const answer = app.demo(context)
  const result = app.evaluate(context, answer)
  assert.equal(result.status, 'bad')
  const { retry } = check(context, answer)
  const patch = replies(context).filter((_, i) => retry.has(context.doc.cues[i].id))
  const fixed = merge(context, answer, patch.join('\n'))
  assert.equal(app.evaluate(context, fixed).downloads[0].name, 'subtitle-loom.srt')
})

test('bad clocks, missing blank lines, invalid encodings and contradictory glossaries are rejected', async () => {
  assert.throws(() => parseSource('1\n00:00:03,000 --> 00:00:01,000\nNo'), /时间/)
  assert.throws(() => parseSource(app.example.source.replace('\n\n2', '\n2')), /分隔空行/)
  assert.throws(() => parseSource('WEBVTT\n\nNOTE hi'), /未找到/)
  assert.throws(() => termsOf('A=B\nA=C'), /多种/)
  await assert.rejects(app.prepare({ files: [new Blob([new Uint8Array([255])])] }), /UTF-8/)
  await assert.rejects(app.prepare({ files: [new Blob(['abc'])], source: 'x' }), /清空/)
})
