import { test } from 'node:test'
import assert from 'node:assert/strict'
import { analyze } from '../src/analysis.mjs'
import { contextReport } from '../src/context.mjs'

function fixture() {
  const files = [
    'src/重构🚀.ts',
    'src/index.ts',
    'tests/app.spec.ts',
    'src/data.ts',
    'src/重构🚀.test.ts',
    'src/unrelated.test.ts',
  ].map((path) => ({ path, symbols: [], lines: 99, external: [], unresolved: [] }))
  const target = files[0].path
  files[0].symbols.push(
    { name: 'internal', line: 2, kind: 'function', exported: false },
    { name: 'render', line: 9, kind: 'function', exported: true }
  )
  files[0].source = 'NEVER_INCLUDE_SOURCE'
  files[0].external.push('vue')
  files[0].unresolved.push('../missing')
  const edges = [
    { from: 'tests/app.spec.ts', to: 'src/index.ts', line: 32, kind: 'import' },
    { from: 'src/index.ts', to: target, line: 7, kind: 'export' },
    { from: target, to: 'src/data.ts', line: 1, kind: 'type' },
    { from: target, to: 'src/data.ts', line: 3, kind: 'dynamic' },
    { from: 'src/data.ts', to: target, line: 5, kind: 'require' },
  ]
  const snapshot = { files, edges, warnings: ['项目索引不完整'] }
  return { snapshot, graph: analyze(snapshot), target }
}

test('context reports direct evidence, indirect impact, candidate certainty and risks', () => {
  const { snapshot, graph, target } = fixture()
  const original = structuredClone(snapshot)
  const report = contextReport(snapshot, graph, target)
  assert.deepEqual(snapshot, original)
  assert.match(report, /99 行，2 个符号，直接依赖 1 个文件，被 2 个文件引用/)
  assert.match(report, /L9 导出 .*render/)
  assert.match(report, /L2 .*internal/)
  assert.ok(report.indexOf('render') < report.indexOf('internal'))
  assert.match(report, /L1 .*type.*src\/data.ts/)
  assert.match(report, /L3 .*dynamic.*src\/data.ts/)
  assert.match(report, /src\/index.ts:7.*export/)
  assert.match(report, /src\/data.ts:5.*require/)
  assert.match(report, /潜在影响 3 个其他文件，候选测试 2 个/)
  assert.match(report, /tests\/app.spec.ts.*距离 2，经 .*src\/index.ts/)
  assert.match(report, /重构🚀.test.ts.*仅同名/)
  assert.match(report, /2 个文件的循环依赖/)
  assert.match(report, /1 条扫描提示/)
  assert.match(report, /\.\.\/missing/)
  assert.match(report, /vue/)
  assert.doesNotMatch(report, /unrelated|NEVER_INCLUDE_SOURCE/)
})

test('all budgets preserve Markdown spans, Unicode and the exact character limit', () => {
  const { snapshot, graph, target } = fixture()
  snapshot.files[0].external.push(...Array(10).fill('x'))
  const full = contextReport(snapshot, graph, target)
  assert.equal(contextReport(snapshot, graph, target, { budget: full.length }), full)
  for (let budget = 0; budget <= full.length; budget++) {
    const report = contextReport(snapshot, graph, target, { budget })
    assert.ok(report.length <= budget)
    assert.ok(report.isWellFormed())
    assert.equal((report.match(/\x60/g) ?? []).length % 2, 0)
    if (budget > 0 && budget < full.length) assert.match(report, /…/)
  }
  assert.throws(() => contextReport(snapshot, graph, 'unknown'), /目标文件/)
  for (const budget of [-1, Infinity, NaN, 0.5, '100']) {
    assert.throws(() => contextReport(snapshot, graph, target, { budget }), RangeError)
  }
})

test('bounded output shares available space across sections when one is very large', () => {
  const { snapshot, graph, target } = fixture()
  for (let i = 0; i < 2000; i++) {
    snapshot.files[0].symbols.push({
      name: 'symbol_' + i,
      line: i + 10,
      kind: 'variable',
      exported: false,
    })
  }
  const report = contextReport(snapshot, graph, target)
  assert.ok(report.length <= 12000)
  assert.match(report, /省略部分内容/)
  assert.match(report, /间接影响/)
  assert.match(report, /候选测试/)
  assert.match(report, /引用本文件的位置/)
  assert.match(report, /直接依赖的引用位置/)
})

test('unsafe filenames and symbols cannot break out of their inline code spans', () => {
  const path = 'src/\x60\n# header\u202e<script>.ts'
  const symbols = [{ name: 'name\x60\n## title\x1b', kind: 'function', line: 1, exported: true }]
  const files = [{ path, symbols, lines: 2, external: [], unresolved: [] }]
  const snapshot = { files, edges: [], warnings: [] }
  const report = contextReport(snapshot, analyze(snapshot), path)
  assert.doesNotMatch(report, /\n# header|\n## title|\u202e|<script>|\x1b/)
  assert.match(report, /\\u0060\\u000a/)
})
