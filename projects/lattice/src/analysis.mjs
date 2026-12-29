// Shared by the browser and CLI. A -> B means that file A depends on file B.
// Use code-unit order so graph traversal is reproducible across host locales.
const comparePath = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

/**
 * Build a directed graph over indexed files only. Repeated imports, re-exports
 * and type references to one file count as a single link between those files.
 * The original snapshot remains intact for displaying individual source lines.
 */
export function analyze({ files, edges }) {
  const paths = [...new Set(files.map((file) => file.path))].sort(comparePath)
  const targets = new Map(paths.map((path) => [path, new Set()]))
  const incoming = new Map(paths.map((path) => [path, []]))
  const outgoing = new Map()
  for (const { from, to } of edges) {
    if (targets.has(to)) targets.get(from)?.add(to)
  }
  let linkCount = 0
  for (const path of paths) {
    const neighbors = [...targets.get(path)].sort(comparePath)
    outgoing.set(path, neighbors)
    linkCount += neighbors.length
    // Paths are already sorted, so the reverse adjacency lists will be too.
    for (const to of neighbors) incoming.get(to).push(path)
  }
  const cycles = cyclicComponents(outgoing, incoming)
  const hubs = paths.sort((a, b) => incoming.get(b).length - incoming.get(a).length || comparePath(a, b))
  return { incoming, outgoing, cycles, hubs, linkCount }
}

// Iterative Kosaraju: both passes remain safe on long chains. Each reported
// group is a strongly connected component, not an ordered walk or a list of
// all possible simple cycles (which could grow exponentially).
function cyclicComponents(outgoing, incoming) {
  const seen = new Set()
  const finished = []
  for (const path of outgoing.keys()) {
    if (seen.has(path)) continue
    const stack = [{ path, next: 0 }]
    seen.add(path)
    while (stack.length) {
      const frame = stack[stack.length - 1]
      const adjacent = outgoing.get(frame.path)
      if (frame.next === adjacent.length) {
        finished.push(frame.path)
        stack.pop()
        continue
      }
      const neighbor = adjacent[frame.next++]
      if (!seen.has(neighbor)) {
        seen.add(neighbor)
        stack.push({ path: neighbor, next: 0 })
      }
    }
  }

  const cycles = []
  // 'seen' now holds every vertex and acts as the remaining work set.
  while (finished.length) {
    const root = finished.pop()
    if (!seen.delete(root)) continue
    const members = []
    const stack = [root]
    while (stack.length) {
      const path = stack.pop()
      members.push(path)
      for (const from of incoming.get(path)) {
        if (seen.delete(from)) stack.push(from)
      }
    }
    if (members.length > 1 || outgoing.get(root).includes(root)) {
      cycles.push(members.sort(comparePath))
    }
  }
  return cycles.sort((a, b) => comparePath(a[0], b[0]))
}

/**
 * Files that transitively depend on path, in breadth-first order.
 * For each result, via is the direct dependency one step nearer to path.
 */
export function impact({ incoming }, path) {
  if (!incoming.has(path)) return []
  const seen = new Set([path])
  const queue = [{ path, distance: 0, via: null }]
  for (let i = 0; i < queue.length; i++) {
    const current = queue[i]
    for (const from of incoming.get(current.path)) {
      if (seen.has(from)) continue
      seen.add(from)
      queue.push({ path: from, distance: current.distance + 1, via: current.path })
    }
  }
  return queue.slice(1)
}

/** Shortest directed dependency chain including both endpoints, or []. */
export function shortestPath({ outgoing }, from, to) {
  if (!outgoing.has(from) || !outgoing.has(to)) return []
  const previous = new Map([[from, null]])
  const queue = [from]
  for (let i = 0; i < queue.length && !previous.has(to); i++) {
    const path = queue[i]
    for (const next of outgoing.get(path)) {
      if (previous.has(next)) continue
      previous.set(next, path)
      if (next === to) break
      queue.push(next)
    }
  }
  if (!previous.has(to)) return []
  const chain = []
  for (let path = to; path !== null; path = previous.get(path)) chain.push(path)
  return chain.reverse()
}
