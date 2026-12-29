import { test } from 'node:test'
import assert from 'node:assert/strict'
import { analyze, impact, shortestPath } from '../src/analysis.mjs'

function graph(paths, links) {
  return analyze({
    files: paths.map((path) => ({ path })),
    edges: links.map(([from, to]) => ({ from, to })),
  })
}

test('preserves source details and counts unique indexed pairs in deterministic order', () => {
  const snapshot = {
    files: ['z', 'a', 'd', 'b'].map((path) => ({ path })),
    edges: [
      { from: 'z', to: 'd', kind: 'type', line: 2 },
      { from: 'a', to: 'd', kind: 'import', line: 3 },
      { from: 'z', to: 'd', kind: 'dynamic', line: 7 },
      { from: 'z', to: 'b', kind: 'export', line: 9 },
      { from: 'b', to: 'missing' },
      { from: 'missing', to: 'b' },
    ],
  }
  const copy = structuredClone(snapshot)
  const result = analyze(snapshot)
  assert.deepEqual(snapshot, copy)
  assert.deepEqual(result.hubs, ['d', 'b', 'a', 'z'])
  assert.equal(result.linkCount, 3)
  assert.deepEqual(result.outgoing.get('z'), ['b', 'd'])
  assert.deepEqual(result.incoming.get('d'), ['a', 'z'])
  assert.deepEqual(result.incoming.get('a'), [])
  assert.deepEqual(result.outgoing.get('d'), [])
  assert.deepEqual(result, analyze({ files: copy.files.reverse(), edges: copy.edges.reverse() }))
})

test('cycles are maximal components, including self-loops, not paths through adjacent groups', () => {
  const result = graph(
    ['f', 'e', 'd', 'c', 'b', 'a', 'g'],
    [
      ['a', 'c'],
      ['c', 'a'],
      ['c', 'b'],
      ['b', 'c'],
      ['c', 'e'],
      ['e', 'd'],
      ['d', 'e'],
      ['f', 'e'],
      ['f', 'f'],
    ]
  )
  assert.deepEqual(result.cycles, [['a', 'b', 'c'], ['d', 'e'], ['f']])
  assert.deepEqual(impact(result, 'f'), [])
  assert.deepEqual(shortestPath(result, 'a', 'd'), ['a', 'c', 'e', 'd'])
  assert.deepEqual(shortestPath(result, 'd', 'a'), [])
  assert.deepEqual(shortestPath(result, 'g', 'g'), ['g'])
})

test('reverse impact gives one shortest explanation per dependent, even in a cycle', () => {
  const result = graph(
    ['a', 'b', 'c', 'd', 'e'],
    [
      ['a', 'b'],
      ['a', 'c'],
      ['b', 'd'],
      ['c', 'd'],
      ['d', 'a'],
      ['d', 'e'],
    ]
  )
  assert.deepEqual(impact(result, 'd'), [
    { path: 'b', distance: 1, via: 'd' },
    { path: 'c', distance: 1, via: 'd' },
    { path: 'a', distance: 2, via: 'b' },
  ])
  assert.deepEqual(shortestPath(result, 'a', 'd'), ['a', 'b', 'd'])
})

test('empty and unknown nodes have no routes or affected files', () => {
  const empty = graph([], [])
  assert.deepEqual(empty.cycles, [])
  assert.deepEqual(empty.hubs, [])
  assert.deepEqual(shortestPath(empty, 'x', 'x'), [])
  assert.deepEqual(impact(empty, 'x'), [])
  assert.deepEqual(shortestPath(graph(['a'], []), 'a', 'missing'), [])
})

test('long chains do not exhaust the JS call stack', () => {
  const paths = Array.from({ length: 25000 }, (_, i) => String(i).padStart(5, '0'))
  const links = paths.slice(1).map((path, i) => [paths[i], path])
  const result = graph(paths, links)
  assert.deepEqual(result.cycles, [])
  assert.deepEqual(shortestPath(result, paths[0], paths.at(-1)), paths)
  assert.equal(impact(result, paths.at(-1)).at(-1).distance, paths.length - 1)
  links.push([paths.at(-1), paths[0]])
  assert.deepEqual(graph(paths, links).cycles, [paths])
})

test('randomized graph queries agree with independent all-pairs distances', () => {
  let seed = 1234
  const random = () => (seed = (1664525 * seed + 1013904223) >>> 0) / 2 ** 32
  const paths = Array.from('abcdefghij')
  for (let trial = 0; trial < 50; trial++) {
    const links = []
    const density = trial / 100
    const dist = paths.map((from, i) =>
      paths.map((to, j) => {
        const edge = random() < density
        if (edge) links.push([from, to])
        return i === j ? 0 : edge ? 1 : Infinity
      })
    )
    for (const k of paths.keys()) {
      for (const i of paths.keys()) {
        for (const j of paths.keys()) dist[i][j] = Math.min(dist[i][j], dist[i][k] + dist[k][j])
      }
    }
    const result = graph(paths, links)
    for (const [i, from] of paths.entries()) {
      const affected = new Map(impact(result, from).map((item) => [item.path, item.distance]))
      const members = paths.filter((_, j) => dist[i][j] + dist[j][i] < Infinity)
      const cyclic = members.length > 1 || result.outgoing.get(from).includes(from)
      assert.deepEqual(
        result.cycles.find((group) => group.includes(from)),
        cyclic ? members : undefined
      )
      for (const [j, to] of paths.entries()) {
        const route = shortestPath(result, from, to)
        assert.equal(route.length, isFinite(dist[i][j]) ? dist[i][j] + 1 : 0)
        for (let n = 1; n < route.length; n++)
          assert.ok(result.outgoing.get(route[n - 1]).includes(route[n]))
        assert.equal(affected.get(to), i !== j && isFinite(dist[j][i]) ? dist[j][i] : undefined)
      }
    }
  }
})
