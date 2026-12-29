import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { makeProbes, grade, buildPrompt } from '../src/probes.js'
import { splitText } from '../src/documents.js'
import { replay, snapshot, restore, counts } from '../src/session.js'
import { htmlReport } from '../src/share.js'
import assert from 'node:assert/strict'
const read = (path) => readFileSync('samples/' + path + '.txt', 'utf8').trim()
const current = splitText(read('current')).units
const previous = splitText(read('previous')).units
const { probes } = makeProbes(current, { previous })
assert.equal(
  buildPrompt(probes).replaceAll('\r\n', '\n').trim(),
  read('questions').replaceAll('\r\n', '\n'),
  'The questions have changed. Obtain a fresh blind answer before comparing results.',
)
const run = restore(
  snapshot({
    probes,
    total: current.length,
    rounds: [{ reply: read('reply'), ids: probes.map((p) => p.id) }],
    name: '周末自然观察 · 当前版',
    oldName: '周末自然观察 · 上一版',
    mode: 'text',
    lang: 'zh',
    demo: false,
  }),
)
const history = replay(run, grade)
const result = history[0].rows
console.log(result.map((r) => [r.id, r.status, r.expected, r.actual]))
console.log(counts(result))
assert.deepEqual(
  result.map((t) => t.status),
  ['hit', 'old', 'miss', 'hit', 'miss', 'hit'],
)
mkdirSync('dist', { recursive: true })
writeFileSync('dist/Readback-trial.html', htmlReport(run, history, true))
writeFileSync('dist/Readback-trial.readback', snapshot(run))
