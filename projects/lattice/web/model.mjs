import { analyze } from '../src/analysis.mjs'
export const leaf = (p) => p.split('/').at(-1)
export const folder = (p) => (p.includes('/') ? p.split('/')[0] : '根目录')
export const colors = ['#66dacc', '#ac9aff', '#f6b56a', '#7db2ff', '#ea93bf', '#a6d578', '#e18379']
export function escape(text) {
  return String(text).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  )
}
export function buildModel(snapshot) {
  const files = new Map(snapshot.files.map((f) => [f.path, f]))
  const graph = analyze(snapshot)
  const folders = new Map()
  const symbols = []
  const references = new Map()
  let lines = 0
  for (const file of files.values()) {
    const dir = folder(file.path)
    folders.set(dir, (folders.get(dir) || 0) + 1)
    lines += file.lines
    for (const sym of file.symbols) symbols.push({ ...sym, path: file.path })
  }
  const palette = new Map(
    [...folders].sort((a, b) => b[1] - a[1]).map(([dir], i) => [dir, colors[i % colors.length]])
  )
  for (const { from, to, line } of snapshot.edges) {
    const key = from + '\0' + to
    if (!references.has(key)) references.set(key, line)
  }
  return { snapshot, files, graph, folders, palette, symbols, lines, references }
}

export function candidates({ files, symbols }, query, onlyFiles = false) {
  const symbolMode = !onlyFiles && query.startsWith('@')
  const key = (symbolMode ? query.slice(1) : query).toLowerCase().trim().replaceAll('\\', '/')
  const results = []
  function add(text, path, symbol) {
    const name = text.toLowerCase()
    let score = 0
    if (name === key) score = 100
    else if (name.startsWith(key)) score = 80
    else if (name.includes(key)) score = 60
    else if (!symbol && path.toLowerCase().includes(key)) score = 40
    else {
      if (key.length < 2 || key.length > name.length) return
      let i = 0
      for (const c of name) if (c === key[i]) i++
      if (i !== key.length) return
      score = 10
    }
    results.push({ path, symbol, score: score - (symbol ? 5 : 0) })
  }
  if (!symbolMode) for (const path of files.keys()) add(leaf(path), path)
  if (!onlyFiles && (symbolMode || key)) for (const sym of symbols) add(sym.name, sym.path, sym)
  return results.sort((a, b) => b.score - a.score).slice(0, 60)
}

export function baseline(snapshot) {
  return {
    date: snapshot.timestamp,
    files: snapshot.files.map(({ path, hash }) => ({ path, hash })),
    edges: snapshot.edges.map(({ from, to }) => ({ from, to })),
  }
}

// Inspect both graphs so a removed import or deleted module still has consumers.
export function compare(before, current) {
  const old = new Map(before.files.map((f) => [f.path, f.hash]))
  const added = [],
    removed = [],
    changed = []
  for (const { path, hash } of current.files.values()) {
    if (!old.has(path)) added.push(path)
    else if (old.get(path) !== hash) changed.push(path)
    old.delete(path)
  }
  removed.push(...old.keys())
  const seeds = [...added, ...removed, ...changed]
  const seen = new Set(seeds)
  for (const graph of [current.graph, analyze(before)]) {
    const queue = [...seeds]
    const visited = new Set(seeds)
    for (let i = 0; i < queue.length; i++) {
      for (const path of graph.incoming.get(queue[i]) || []) {
        if (visited.has(path)) continue
        visited.add(path)
        queue.push(path)
        if (current.files.has(path)) seen.add(path)
      }
    }
  }
  return { added, removed, changed, affected: [...seen].slice(seeds.length) }
}
export function toTree(files) {
  const root = { dirs: new Map(), paths: [] }
  for (const path of files.keys()) {
    let parent = root
    for (const name of path.split('/').slice(0, -1)) {
      if (!parent.dirs.has(name)) parent.dirs.set(name, { dirs: new Map(), paths: [] })
      parent = parent.dirs.get(name)
    }
    parent.paths.push(path)
  }
  return root
}
