import test from 'node:test'
import assert from 'node:assert/strict'
import { reviewChanges, reviewMarkdown } from '../src/review.mjs'

const file = (path, fields = {}) => ({ path, hash: path, symbols: [], unresolved: [], ...fields })
const symbol = (name, line = 5, kind = 'function') => ({ name, line, kind, exported: true })
const edge = (from, to, line = 1, kind = 'import') => ({ from, to, line, kind })
const snapshot = (files, edges = []) => ({ files, edges, warnings: [] })

test('review is deterministic, serializable and returns evidence for possible renamed exports', () => {
  const before = snapshot(
    [
      file('api.ts', {
        symbols: [
          symbol('start', 12),
          symbol('start', 3),
          symbol('Mode', 8, 'type'),
          { name: 'internal' },
        ],
      }),
      file('barrel.ts'),
      file('entry.ts'),
      file('test/flow.spec.mts'),
    ],
    [
      edge('barrel.ts', 'api.ts', 7),
      edge('barrel.ts', 'api.ts', 3, 'export'),
      edge('entry.ts', 'barrel.ts', 8),
      edge('test/flow.spec.mts', 'entry.ts', 4),
    ]
  )
  const after = structuredClone(before)
  after.files[0] = file('api.ts', { hash: 'v2', symbols: [symbol('begin'), symbol('Mode', 4, 'class')] })
  const originals = structuredClone([before, after])
  const report = reviewChanges(before, after)
  assert.deepEqual([before, after], originals)
  assert.deepEqual(JSON.parse(JSON.stringify(report)), report)
  assert.deepEqual(report.changes, [
    {
      path: 'api.ts',
      status: 'modified',
      removedExports: ['start'],
      addedExports: ['begin'],
      renames: [{ from: 'start', to: 'begin' }],
    },
  ])
  assert.deepEqual(
    report.findings.map((f) => [f.kind, f.severity, f.version, f.line]),
    [
      ['removed-export', 'high', 'before', 3],
      ['changed-export-kind', 'medium', 'after', 4],
    ]
  )
  assert.equal(report.findings[0].candidate, 'begin')
  assert.deepEqual(report.findings[0].evidence, edge('barrel.ts', 'api.ts', 3, 'export'))
  assert.deepEqual(
    report.affected.map((a) => [a.path, a.distance, a.via, a.source, a.line, a.version]),
    [
      ['barrel.ts', 1, 'api.ts', 'api.ts', 3, 'after'],
      ['entry.ts', 2, 'barrel.ts', 'api.ts', 8, 'after'],
      ['test/flow.spec.mts', 3, 'entry.ts', 'api.ts', 4, 'after'],
    ]
  )
  assert.equal(report.tests[0].distance, 3)
  assert.equal(report.totals.affected, 3)
  assert.match(reviewMarkdown(report), /barrel\.ts:3/)
  for (const s of [before, after]) {
    s.files.reverse()
    s.edges.reverse()
    for (const f of s.files) f.symbols.reverse()
  }
  assert.deepEqual(reviewChanges(before, after), report)
})

test('deleted file retains baseline consumers and import lines, without fabricating cross-version paths', () => {
  const before = snapshot(
    [file('old.ts'), file('bridge.ts'), file('test/old.test.ts'), file('unrelated.ts')],
    [edge('bridge.ts', 'old.ts', 4), edge('test/old.test.ts', 'bridge.ts', 15)]
  )
  const after = snapshot(
    [file('bridge.ts', { unresolved: ['./old'] }), file('test/old.test.ts'), file('unrelated.ts')],
    [edge('test/old.test.ts', 'bridge.ts', 10), edge('unrelated.ts', 'bridge.ts', 2)]
  )
  const report = reviewChanges(before, after)
  assert.deepEqual(
    report.changes.map((r) => [r.path, r.status]),
    [['old.ts', 'deleted']]
  )
  assert.deepEqual(
    report.affected.map((r) => [r.path, r.version, r.distance, r.line]),
    [
      ['bridge.ts', 'before', 1, 4],
      ['test/old.test.ts', 'before', 2, 15],
    ]
  )
  assert.equal(report.tests[0].version, 'before')
  assert.equal(report.findings[0].kind, 'unresolved')
  assert.equal(report.findings[0].specifier, './old')
  assert.equal(report.findings[1].kind, 'deleted-file')
  assert.deepEqual(report.dependencies, { removed: [before.edges[0]], added: [after.edges[1]] })
  assert.deepEqual([report.totals.addedEdges, report.totals.removedEdges], [1, 1])
})

test('new cycle evidence is specific to an introduced edge, including loops and repeated references', () => {
  const before = snapshot([file('a'), file('b'), file('c')], [edge('a', 'b', 1), edge('c', 'c')])
  const after = snapshot(before.files, [
    edge('a', 'b', 2),
    edge('c', 'c'),
    edge('b', 'a', 9),
    edge('b', 'a', 3, 'type'),
    edge('b', 'a', 3),
    edge('a', 'a', 8),
  ])
  const report = reviewChanges(before, after)
  assert.deepEqual(report.dependencies, { added: [edge('a', 'a', 8), edge('b', 'a', 3)], removed: [] })
  assert.equal(report.findings.length, 1)
  const [finding] = report.findings
  assert.equal(finding.kind, 'new-cycle')
  assert.deepEqual(finding.members, ['a', 'b'])
  assert.deepEqual(finding.evidence, edge('a', 'a', 8))
  assert.equal(finding.line, 8)
  assert.deepEqual(reviewChanges(after, after).findings, [])
  assert.deepEqual(reviewChanges(after, before).findings, [])
})

test('ambiguous identifiers and file moves remain conservative', () => {
  const before = snapshot([
    file('a.ts', { symbols: [symbol('foo')] }),
    file('old.ts'),
    file('old2.ts'),
    file('empty.ts', { size: 0 }),
  ])
  const after = snapshot([
    file('a.ts', { hash: 'b', symbols: [symbol('bar'), symbol('baz')] }),
    file('next.ts', { hash: 'old.ts' }),
    file('copy-a.ts', { hash: 'old2.ts' }),
    file('copy-b.ts', { hash: 'old2.ts' }),
    file('blank.ts', { hash: 'empty.ts', size: 0 }),
  ])
  const result = reviewChanges(before, after)
  assert.equal(result.changes.find((r) => r.path === 'a.ts').renames.length, 0)
  assert.deepEqual(
    result.findings.filter((f) => f.kind === 'file-move').map((f) => [f.path, f.candidate]),
    [['old.ts', 'next.ts']]
  )
  assert.equal(result.findings.find((f) => f.kind === 'removed-export').severity, 'medium')
})

test('ranks tests by evidence across JS/TS, Python, Go and Rust, excluding deleted tests', () => {
  const changed = ['a.ts', 'pkg/b.py', 'api/c.go', 'src/d.rs', 'src/lib.rs', 'test/new.test.ts']
  const linked = ['tests/integration.py', 'web/a.spec.tsx']
  const fallback = [
    '__tests__/a.js',
    'tests/test_b.py',
    'api/c_test.go',
    'api/server_test.go',
    'tests/d.rs',
  ]
  const others = [
    'tests/test_a.py',
    'unrelated/c.go',
    'tests/other.rs',
    'tests/__init__.py',
    'pkg/d_test.go',
  ]
  const files = [...changed, ...linked, ...fallback, ...others].map((p) => file(p))
  const edges = [edge(linked[0], changed[1]), edge(linked[1], linked[0])]
  const before = snapshot([...files, file('test/removed.test.js')], edges)
  const after = snapshot(
    files.map((f) => (changed.includes(f.path) ? { ...f, hash: 'new-' + f.path } : f)),
    edges
  )
  after.files.find((f) => f.path === 'src/lib.rs').symbols = [
    { name: 'tests::run', test: true, exported: false },
  ]
  const { tests } = reviewChanges(before, after)
  assert.deepEqual(
    tests.slice(0, 4).map((r) => [r.path, r.distance]),
    [
      ['src/lib.rs', 0],
      ['test/new.test.ts', 0],
      [linked[0], 1],
      [linked[1], 2],
    ]
  )
  assert.deepEqual(
    tests.slice(4).map((r) => r.path),
    fallback.sort()
  )
  assert(tests.every((t) => t.reason))
})

test('legacy baselines omit unknown comparisons and warnings explain incomplete data', () => {
  const before = {
    files: [
      { path: 'x', hash: 'v1' },
      { path: 'y', hash: 'v1' },
    ],
    edges: [{ from: 'y', to: 'x' }],
  }
  const after = snapshot([
    file('x', { hash: 'v2', unresolved: ['./old'], symbols: [symbol('added')] }),
    file('y', { hash: 'v1' }),
  ])
  after.warnings = ['diagnostic payload to omit']
  const report = reviewChanges(before, after)
  assert.deepEqual(report.changes[0].addedExports, [])
  assert.deepEqual(report.findings, [])
  assert.equal(report.affected[0].version, 'before')
  assert.equal(report.warnings.length, 2)
  assert.doesNotMatch(reviewMarkdown(report), /diagnostic payload/)
  assert.throws(() => reviewChanges({}, after), TypeError)
  assert.throws(() => reviewChanges(snapshot([file('x'), file('x')]), after), TypeError)
})

test('new unresolved references on unchanged files retain only new names and earliest available evidence', () => {
  const before = snapshot([file('x', { unresolved: ['already'] })])
  const after = snapshot([
    file('x', {
      unresolved: ['already', 'new', { specifier: 'new', line: 5 }, { specifier: 'new', line: 4 }],
    }),
  ])
  const report = reviewChanges(before, after)
  assert.equal(report.totals.findings, 1)
  assert.equal(report.findings[0].specifier, 'new')
  assert.equal(report.findings[0].line, 4)
  assert.equal(report.totals.changes, 0)
})

test('Markdown uses safe bounded rows at every budget and does not copy source payloads', () => {
  const path = 'src/重构🚀\x60\n## Rogue\u202e<script>.tsx'
  const before = snapshot(
    [file(path, { symbols: [symbol('bad\x60\x1bname')] }), file('tests/a.ts')],
    [edge('tests/a.ts', path, 4)]
  )
  const after = snapshot([
    file(path, { hash: 'v2', source: 'RAW_CONTENT', unresolved: ['\n# Evil'] }),
    file('tests/a.ts'),
  ])
  const report = reviewChanges(before, after)
  const full = reviewMarkdown(report)
  assert.doesNotMatch(full, /RAW_CONTENT|\n## Rogue|<script>|\u202e|\x1b|\n# Evil/)
  assert.match(full, /\\u0060\\u000a/)
  assert.equal(reviewMarkdown(report, { budget: full.length }), full)
  for (let budget = 0; budget < full.length; budget++) {
    const text = reviewMarkdown(report, { budget })
    assert(text.length <= budget)
    assert(text.isWellFormed())
    assert.equal((text.match(/\x60/g) ?? []).length % 2, 0)
    if (budget) assert.match(text, /…/)
  }
  for (const budget of [-1, 0.5, NaN, Infinity, '200'])
    assert.throws(() => reviewMarkdown(report, { budget }), RangeError)
})

test('deep graphs keep exact totals while limiting output without dropping distant tests', () => {
  const files = Array.from({ length: 4000 }, (_, i) =>
    file(i === 3999 ? 'tests/integration.rs' : i + '.rs')
  )
  const edges = files.slice(1).map((f, i) => edge(f.path, files[i].path))
  const before = snapshot(files, edges)
  const after = snapshot([file('0.rs', { hash: 'new' }), ...files.slice(1)], edges)
  const report = reviewChanges(before, after)
  assert.equal(report.totals.affected, 3999)
  assert.equal(report.affected.length, 2000)
  assert.equal(report.truncated, true)
  assert.equal(report.tests[0].distance, 3999)
  assert.match(reviewMarkdown(report), /tests\/integration\.rs/)
  assert(reviewMarkdown(report).length <= 16000)
})
