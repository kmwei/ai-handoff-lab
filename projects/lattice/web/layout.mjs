import { leaf } from './model.mjs'

// Work in world coordinates independent of viewport. A bounded subgraph
// preserves frame time and limits the quadratic collision pass on huge repos.
export function neighborhood(graph, start, limit = 110) {
  const result = [start],
    seen = new Set(result)
  for (let i = 0; i < result.length && result.length < limit; i++) {
    for (const p of [...graph.outgoing.get(result[i]), ...graph.incoming.get(result[i])]) {
      if (!seen.has(p)) {
        seen.add(p)
        result.push(p)
      }
      if (result.length === limit) break
    }
  }
  for (const p of graph.hubs) {
    if (result.length === limit) break
    if (!seen.has(p)) result.push(p)
  }
  return result
}

export function layout(paths, graph, mode, aspect = 1.4) {
  const n = paths.length
  const nodes = paths.map((path, i) => {
    const degree = graph.incoming.get(path).length + graph.outgoing.get(path).length
    const a = i * 2.39996
    const spread = Math.sqrt(i) * 90
    const name = leaf(path)
    const label = name.length > 24 ? name.slice(0, 15) + '…' + name.slice(-7) : name
    return {
      path,
      x: Math.cos(a) * spread,
      y: Math.sin(a) * spread * 0.84,
      r: Math.min(19, 8 + Math.sqrt(degree) * 2.4),
      label,
      width: Math.max(72, label.length * 7.5 + 18),
      dx: 0,
      dy: 0,
    }
  })
  const byPath = new Map(nodes.map((node) => [node.path, node]))
  const edges = []
  for (const from of nodes) {
    for (const to of graph.outgoing.get(from.path)) {
      if (!byPath.has(to)) continue
      if (mode === 'route' && paths[paths.indexOf(from.path) + 1] !== to) continue
      edges.push([from, byPath.get(to)])
    }
  }
  if (mode === 'route') {
    const cols = aspect < 0.85 && n < 6 ? 1 : Math.min(4, Math.ceil(Math.sqrt(n * aspect)))
    for (let i = 0; i < n; i++) {
      const row = Math.floor(i / cols)
      nodes[i].x = (row % 2 ? cols - 1 - (i % cols) : i % cols) * 210
      nodes[i].y = row * 128
    }
  } else {
    // Keep isolated components in frame. Reserve enough space for each
    // filename and let the viewport shape determine the simulation box.
    const area = Math.max(4, n) * 20750
    const halfX = Math.max(85, Math.sqrt(area * aspect) / 2)
    const halfY = Math.max(76, Math.sqrt(area / aspect) / 2)
    for (let step = 0; step < 245; step++) {
      const heat = 1 - step / 245
      for (const v of nodes) {
        v.dx = -v.x * 0.033
        v.dy = -v.y * 0.033
      }
      for (const [a, b] of edges) {
        if (a === b) continue
        const dx = b.x - a.x,
          dy = b.y - a.y
        const f = (1 - 142 / Math.max(1, Math.hypot(dx, dy))) * 0.105
        a.dx += dx * f
        a.dy += dy * f
        b.dx -= dx * f
        b.dy -= dy * f
      }
      for (let i = 0; i < n; i++)
        for (let j = 0; j < i; j++) {
          const a = nodes[i],
            b = nodes[j],
            dx = a.x - b.x,
            dy = a.y - b.y
          const d = Math.max(1, Math.hypot(dx, dy))
          const f = 660 / (d * d)
          a.dx += dx * f
          a.dy += dy * f
          b.dx -= dx * f
          b.dy -= dy * f
          const overlapX = (a.width + b.width) / 2 + 10 - Math.abs(dx)
          const overlapY = 88 - Math.abs(dy)
          if (overlapX > 0 && overlapY > 0) {
            const k = 0.38 / (heat + 0.04)
            if (overlapX < overlapY) {
              const push = (dx >= 0 ? 1 : -1) * overlapX * k
              a.dx += push
              b.dx -= push
            } else {
              const push = (dy >= 0 ? 1 : -1) * overlapY * k
              a.dy += push
              b.dy -= push
            }
          }
        }
      for (const v of nodes) {
        const damp = Math.min(0.42, 22 / Math.max(1, Math.hypot(v.dx, v.dy))) * heat
        v.x += v.dx * damp
        v.y += v.dy * damp
        const boundX = halfX - v.width / 2,
          boundY = halfY - 38
        v.x = Math.max(-boundX, Math.min(boundX, v.x))
        v.y = Math.max(-boundY, Math.min(boundY, v.y))
      }
    }
  }
  if (mode !== 'route')
    for (let k = 0; k < 50; k++) {
      let overlaps = 0
      for (let i = 0; i < n; i++)
        for (let j = 0; j < i; j++) {
          const a = nodes[i],
            b = nodes[j],
            dx = a.x - b.x,
            dy = a.y - b.y
          const overlapX = (a.width + b.width) / 2 + 4 - Math.abs(dx)
          const overlapY = 79 - Math.abs(dy)
          if (overlapX <= 0.1 || overlapY <= 0.1) continue
          overlaps++
          if (overlapX < overlapY) {
            const move = (dx >= 0 ? 1 : -1) * overlapX * 0.51
            a.x += move
            b.x -= move
          } else {
            const move = (dy >= 0 ? 1 : -1) * overlapY * 0.51
            a.y += move
            b.y -= move
          }
        }
      if (!overlaps) break
    }
  return { nodes, edges, byPath }
}

export function curve(a, b) {
  if (a === b) return 'M ' + a.x + ' ' + (a.y - a.r) + ' c 0 -46 55 -8 ' + (a.r + 5) + ' 0'
  const angle = Math.atan2(b.y - a.y, b.x - a.x)
  const dx = Math.cos(angle),
    dy = Math.sin(angle)
  const x = a.x + dx * (a.r + 4),
    y = a.y + dy * (a.r + 4)
  const u = b.x - dx * (b.r + 7),
    v = b.y - dy * (b.r + 7)
  const bend = Math.min(42, Math.hypot(x - u, y - v) * 0.105)
  return (
    'M' +
    x +
    ' ' +
    y +
    ' Q' +
    ((x + u) / 2 + dy * bend) +
    ' ' +
    ((y + v) / 2 - dx * bend) +
    ' ' +
    u +
    ' ' +
    v
  )
}
