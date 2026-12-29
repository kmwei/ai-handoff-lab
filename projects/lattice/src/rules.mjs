// Architecture policies are data only. Paths use the same case-sensitive
// project-relative spelling as indexProject. No glob expansion or file access.
function fields(value, keys, location) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(location + ' 应为 JSON 对象')
  }
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) throw new Error(location + ' 包含未知字段 ' + key)
  }
}

function selector(path, location) {
  if (
    typeof path !== 'string' ||
    !path.trim() ||
    /[:\\*?\x00-\x1f\x7f]/.test(path) ||
    path
      .replace(/\/$/, '')
      .split('/')
      .some((part) => !part || part === '.' || part === '..')
  ) {
    throw new Error(location + ' 应为项目内的文件路径或以 / 结尾的目录，不能包含通配符')
  }
}

function matches(path, pattern) {
  return pattern.endsWith('/') ? path.startsWith(pattern) : path === pattern
}

/** Parse a UTF-8 rules file (including Windows editor BOMs). */
export function parseRules(text) {
  let config
  try {
    config = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    throw new Error('规则文件必须是有效的 JSON，请检查引号、逗号和注释')
  }
  fields(config, ['deny'], '规则文件')
  if (!Array.isArray(config.deny) || !config.deny.length) {
    throw new Error('deny 应为非空规则数组')
  }
  const names = new Set()
  return config.deny.map((rule, index) => {
    const location = 'deny[' + index + ']'
    fields(rule, ['name', 'from', 'to', 'except', 'transitive'], location)
    const { name, from, to, except = [], transitive = false } = rule
    if (typeof name !== 'string' || !name.trim() || names.has(name.trim())) {
      throw new Error(location + '.name 应为非空且不重复的规则名')
    }
    names.add(name.trim())
    selector(from, location + '.from')
    selector(to, location + '.to')
    if (typeof transitive !== 'boolean') throw new Error(location + '.transitive 应为布尔值')
    if (!Array.isArray(except)) throw new Error(location + '.except 应为文件路径数组')
    for (const file of except) {
      selector(file, location + '.except')
      if (!to.endsWith('/') || !matches(file, to) || file.endsWith('/')) {
        throw new Error(location + '.except 只能列出 to 目录内的具体文件')
      }
    }
    return { name: name.trim(), from, to, except: new Set(except), transitive }
  })
}

// One multi-source BFS per transitive rule, walking backwards from all denied
// targets. Reuse suffixes instead of searching again for each potential source.
function nearestTargets(graph, targets, evidence) {
  const reached = new Map()
  const queue = [...targets]
  for (const to of targets) reached.set(to, { to, distance: 0 })
  for (let i = 0; i < queue.length; i++) {
    const path = queue[i]
    const suffix = reached.get(path)
    for (const from of graph.incoming.get(path)) {
      if (reached.has(from)) continue
      const edge = evidence.get(from).get(path)
      reached.set(from, {
        to: suffix.to,
        distance: suffix.distance + 1,
        edge,
        last: suffix.last ?? edge,
      })
      queue.push(from)
    }
  }
  return reached
}

// Repeating the entire chain for every file would require quadratic output on
// a long chain. Retain the first 11 locations and the final boundary crossing.
function trace(rule, first, reached) {
  let current = reached.get(first.to)
  const { to, last } = current
  const distance = current.distance + 1
  const steps = [first]
  while (current.distance && steps.length < 11) {
    steps.push(current.edge)
    current = reached.get(current.edge.to)
  }
  if (current.distance) steps.push(last)
  return { rule, from: first.from, to, distance, steps, omittedSteps: distance - steps.length }
}

/** Return all direct violations and, otherwise, one nearest indirect target
 * per matching source. The graph must be analyze(snapshot) for this snapshot.
 */
export function checkRules(snapshot, graph, rules) {
  const violations = []
  const ruleWarnings = []
  const evidence = new Map()
  for (const edge of snapshot.edges) {
    if (!evidence.has(edge.from)) evidence.set(edge.from, new Map())
    const edges = evidence.get(edge.from)
    const first = edges.get(edge.to)
    if (!first || edge.line < first.line || (edge.line === first.line && edge.kind < first.kind)) {
      edges.set(edge.to, edge)
    }
  }
  for (const rule of rules) {
    const sources = []
    const targets = new Set()
    let matchedTarget = false
    for (const path of graph.outgoing.keys()) {
      if (matches(path, rule.from)) sources.push(path)
      if (matches(path, rule.to)) {
        matchedTarget = true
        if (!rule.except.has(path)) targets.add(path)
      }
    }
    if (!sources.length) ruleWarnings.push(rule.name + ' 未匹配到来源文件 ' + rule.from)
    if (!matchedTarget) ruleWarnings.push(rule.name + ' 未匹配到目标文件 ' + rule.to)
    if (!sources.length || !targets.size) continue
    const reached = rule.transitive ? nearestTargets(graph, targets, evidence) : null
    for (const from of sources) {
      let direct = false
      let nearest
      for (const to of graph.outgoing.get(from)) {
        // Inspect actual outgoing edges, even if 'from' is itself in targets.
        // An overlapping selector alone never constitutes an import.
        if (!targets.has(to)) {
          if (
            reached?.has(to) &&
            (!nearest || reached.get(to).distance < reached.get(nearest).distance)
          ) {
            nearest = to
          }
          continue
        }
        direct = true
        violations.push({
          rule: rule.name,
          from,
          to,
          distance: 1,
          steps: [evidence.get(from).get(to)],
          omittedSteps: 0,
        })
      }
      if (!direct && nearest) violations.push(trace(rule.name, evidence.get(from).get(nearest), reached))
    }
  }
  return { violations, ruleWarnings }
}
