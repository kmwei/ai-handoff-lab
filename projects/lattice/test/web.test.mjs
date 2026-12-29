import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildModel, baseline, compare, candidates, escape } from '../web/model.mjs'
import { neighborhood, layout, curve } from '../web/layout.mjs'

function repo(paths, pairs = []) {
  return buildModel({
    timestamp: 100,
    files: paths.map(([path, hash = 'v1']) => ({
      path,
      hash,
      lines: 4,
      symbols: [{ name: 'createGraph', line: 2 }],
    })),
    edges: pairs.map(([from, to]) => ({ from, to, line: 3 })),
  })
}

test('change impact covers deleted modules, changed code, new files and both versions', () => {
  const old = repo(
    [['a'], ['b'], ['c'], ['d'], ['e']],
    [
      ['a', 'b'],
      ['b', 'c'],
      ['d', 'e'],
    ]
  )
  const next = repo(
    [['a'], ['b'], ['d'], ['e', 'v2'], ['f']],
    [
      ['a', 'b'],
      ['d', 'f'],
    ]
  )
  const previous = JSON.parse(JSON.stringify(baseline(old.snapshot)))
  const diff = compare(previous, next)
  assert.deepEqual(diff.added, ['f'])
  assert.deepEqual(diff.removed, ['c'])
  assert.deepEqual(diff.changed, ['e'])
  assert.deepEqual(diff.affected.sort(), ['a', 'b', 'd'])
  assert.ok(Object.values(compare(previous, old)).every((xs) => !xs.length))
})

test('search prioritizes filenames, supports Windows separators, symbol mode and subsequences', () => {
  const repo1 = repo([['foo.ts'], ['tools/follow.ts']])
  assert.equal(candidates(repo1, 'FoO.ts')[0].path, 'foo.ts')
  assert.equal(candidates(repo1, 'tools\\follow')[0].path, 'tools/follow.ts')
  assert.equal(candidates(repo1, '@crgrp')[0].symbol.line, 2)
  assert.equal(candidates(repo1, 'create', true).length, 0)
  assert.equal(escape('<>&"'), '&lt;&gt;&amp;&quot;')
})

test('dense maps stay bounded and deterministic even with isolates, mutual edges and self loops', () => {
  const files = Array.from({ length: 500 }, (_, i) => ['src/模块' + i + '.ts'])
  const pairs = files.slice(0, 240).map(([path]) => [path, files[0][0]])
  const { graph } = repo(files, [...pairs, [files[0][0], files[1][0]]])
  const paths = neighborhood(graph, files[0][0])
  assert.equal(paths.length, 110)
  assert.equal(new Set(paths).size, 110)
  const map = layout(paths, graph, 'map')
  assert.equal(map.nodes.length, 110)
  assert.ok(map.edges.every(([a, b]) => !/NaN|Infinity/.test(curve(a, b))))
  const small = neighborhood(graph, files.at(-1)[0], 10)
  assert.equal(small[0], files.at(-1)[0])
  assert.deepEqual(layout(small, graph, 'map', 0.5), layout(small, graph, 'map', 0.5))
})

test('route draws only adjacent directed edges, with no unrelated shortcuts', () => {
  const paths = ['a', 'b', 'c', 'd']
  const { graph } = repo(
    paths.map((p) => [p]),
    [
      ['a', 'b'],
      ['b', 'c'],
      ['c', 'd'],
      ['c', 'a'],
      ['a', 'c'],
    ]
  )
  assert.deepEqual(
    layout(paths, graph, 'route').edges.map(([a, b]) => a.path + b.path),
    ['ab', 'bc', 'cd']
  )
})
