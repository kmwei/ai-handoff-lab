import { analyze } from './analysis.mjs'

// Review metadata only. Both snapshots and all repository-controlled strings
// are treated as data. Keep traversal, evidence selection and output stable.
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const ordered = (items) => [...items].sort(compare)
const rowLimit = 2000
const symbolLimit = 32
const severities = ['high', 'medium', 'info']
const lineNumber = (n) => (Number.isSafeInteger(n) && n > 0 ? n : null)

function prepare(snapshot) {
  if (!Array.isArray(snapshot?.files) || !Array.isArray(snapshot.edges)) {
    throw new TypeError('审查需要包含 files 和 edges 数组的索引')
  }
  const files = new Map()
  for (const file of snapshot.files) {
    if (typeof file?.path !== 'string' || !file.path || files.has(file.path)) {
      throw new TypeError('索引含空路径或重复文件')
    }
    files.set(file.path, file)
  }
  const graph = analyze(snapshot)
  // A line move or an additional import of an existing file does not change
  // dependency topology. Keep only the earliest evidence for each file pair.
  const evidence = new Map()
  for (const { from, to, line, kind } of snapshot.edges) {
    if (!files.has(from) || !files.has(to)) continue
    if (!evidence.has(from)) evidence.set(from, new Map())
    const targets = evidence.get(from)
    const prev = targets.get(to)
    const position = lineNumber(line) ?? Infinity
    const type = typeof kind === 'string' ? kind : ''
    const first = prev?.line ?? Infinity
    if (!prev || position < first || (position === first && type < (prev.kind ?? ''))) {
      const edge = { from, to }
      if (position !== Infinity) edge.line = position
      if (type) edge.kind = type
      targets.set(to, edge)
    }
  }
  return { files, graph, evidence }
}

// Multi-source reverse BFS on each graph separately. Never concatenate
// a path from the baseline with one from the current version.
function walk(version, graph, evidence, seeds) {
  const reached = new Map()
  const queue = []
  for (const path of seeds) {
    if (!graph.incoming.has(path)) continue
    reached.set(path, { distance: 0, source: path })
    queue.push(path)
  }
  for (let i = 0; i < queue.length; i++) {
    const via = queue[i]
    const { distance, source } = reached.get(via)
    for (const path of graph.incoming.get(via)) {
      if (reached.has(path)) continue
      const row = { path, source, via, distance: distance + 1, version }
      const line = evidence.get(path).get(via).line
      if (line) row.line = line
      reached.set(path, row)
      queue.push(path)
    }
  }
  return reached
}

function impactRows(old, current, seeds) {
  const prior = walk('before', old.graph, old.evidence, seeds)
  const next = walk('after', current.graph, current.evidence, seeds)
  const result = []
  for (const path of current.files.keys()) {
    if (seeds.has(path)) continue
    const a = prior.get(path),
      b = next.get(path)
    if (a || b) result.push(!b || (a && a.distance < b.distance) ? a : b)
  }
  return result.sort((a, b) => a.distance - b.distance || compare(a.path, b.path))
}

function publicNames(file) {
  const symbols = new Map()
  for (const symbol of file?.symbols ?? []) {
    if (!symbol.exported || typeof symbol.name !== 'string' || !symbol.name) continue
    const { name } = symbol
    const record = {
      kind: typeof symbol.kind === 'string' ? symbol.kind : '',
      line: lineNumber(symbol.line),
    }
    const prev = symbols.get(name)
    const position = record.line ?? Infinity,
      first = prev?.line ?? Infinity
    if (!prev || position < first || (position === first && record.kind < prev.kind))
      symbols.set(name, record)
  }
  return symbols
}

function unresolved(file) {
  const missing = new Map()
  for (const ref of file?.unresolved ?? []) {
    const specifier = typeof ref === 'string' ? ref : ref?.specifier
    if (!specifier || typeof specifier !== 'string') continue
    const line = lineNumber(ref.line)
    if (!missing.has(specifier) || (line && line < (missing.get(specifier) ?? Infinity))) {
      missing.set(specifier, line)
    }
  }
  return missing
}

function moves(changes, old, current) {
  const byHash = { added: new Map(), deleted: new Map() }
  for (const { path, status } of changes) {
    if (status === 'modified') continue
    const file = (status === 'deleted' ? old : current).files.get(path)
    if (!file.hash || file.size === 0) continue
    const seen = byHash[status]
    seen.set(file.hash, seen.has(file.hash) ? null : path)
  }
  const result = new Map()
  for (const [hash, from] of byHash.deleted) {
    const to = byHash.added.get(hash)
    if (from && to) result.set(from, to)
  }
  return result
}

function describe(path, file) {
  const parts = path.toLowerCase().split('/')
  const name = parts.pop()
  const ext = name.split('.').at(-1)
  const language = /^[cm]?[jt]sx?$/.test(ext) ? 'js' : ext
  const stem = name.replace(/\.[^.]*$/, '')
  const inline = file.symbols?.some((s) => s.test === true)
  const suite = parts.some((p) => ['test', 'tests', '__tests__', 'spec', 'specs'].includes(p))
  const conventions = {
    js: /\.(?:spec|test)$/,
    py: /^(?:test_|tests?$)|_test$/,
    go: /_test$/,
    rs: /_(?:tests?|spec)$/,
  }
  const named = Object.hasOwn(conventions, language) && conventions[language].test(stem)
  const test = inline || named || (suite && language !== 'go' && stem !== '__init__')
  let key = stem
  if (language === 'js') key = key.replace(/\.(?:spec|test)$/, '')
  else if (language === 'py') key = key.replace(/^test_/, '').replace(/_test$/, '')
  else key = key.replace(/_(?:tests?|spec)$/, '')
  if (['__init__', 'mod', 'index'].includes(key) && parts.length) key = parts.at(-1)
  return {
    test,
    inline,
    key: language + '/' + key,
    go: language === 'go' ? path.slice(0, path.lastIndexOf('/') + 1) : null,
  }
}

function candidateTests(old, current, seeds, affected) {
  const related = new Map(affected.map((r) => [r.path, r]))
  const stems = new Map(),
    packages = new Map()
  for (const path of seeds) {
    const info = describe(path, current.files.get(path) ?? old.files.get(path))
    if (info.test && !info.inline) continue
    if (!stems.has(info.key)) stems.set(info.key, path)
    if (info.go !== null && !packages.has(info.go)) packages.set(info.go, path)
  }
  const rows = []
  for (const [path, file] of current.files) {
    const { test, inline, key, go } = describe(path, file)
    if (!test) continue
    if (seeds.has(path)) {
      rows.push({
        path,
        reason: inline ? '文件已改动，含内联测试' : '测试文件本身有变更',
        distance: 0,
        source: path,
        version: 'after',
      })
    } else if (related.has(path)) {
      const r = related.get(path)
      rows.push({
        ...r,
        reason: r.version === 'after' ? '当前依赖链可达变更文件' : '基线依赖链曾指向变更文件',
      })
    } else if (stems.has(key)) {
      rows.push({ path, reason: '文件同名，未发现静态依赖路径', source: stems.get(key) })
    } else if (go !== null && packages.has(go)) {
      rows.push({ path, reason: '同一目录的 Go 包测试，未确认覆盖范围', source: packages.get(go) })
    }
  }
  return rows.sort(
    (a, b) => (a.distance ?? Infinity) - (b.distance ?? Infinity) || compare(a.path, b.path)
  )
}

function edgeChanges(old, current, totals, add) {
  const dependencies = { added: [], removed: [] }
  const component = new Map()
  const reported = new Set()
  for (const members of current.graph.cycles) for (const path of members) component.set(path, members)
  for (const [name, a, b] of [
    ['added', current, old],
    ['removed', old, current],
  ]) {
    for (const [from, targets] of a.graph.outgoing) {
      for (const to of targets) {
        if (b.evidence.get(from)?.has(to)) continue
        const edge = a.evidence.get(from).get(to)
        totals[name + 'Edges']++
        if (dependencies[name].length < rowLimit) dependencies[name].push(edge)
        // An added edge whose endpoints are mutually reachable is evidence
        // of a new cycle, including inside a pre-existing cyclic component.
        const members = component.get(from)
        if (name !== 'added' || !members || component.get(to) !== members || reported.has(members))
          continue
        reported.add(members)
        add(
          'medium',
          'new-cycle',
          from,
          'after',
          '新增引用指向 ' + to + '，形成循环依赖。当前循环组含 ' + members.length + ' 个文件。',
          { evidence: edge, memberCount: members.length, members: members.slice(0, symbolLimit) },
          edge.line
        )
      }
    }
  }
  return dependencies
}

function sameSet(a, b) {
  return a.size === b.size && [...a.keys()].every((key) => b.has(key))
}

// A digest is authoritative. Resolution can change even when the importing
// source is identical, for example after its dependency has been deleted.
function modified(path, old, current, a, b, added, removed, oldNames, newNames, previous, missing) {
  if (a.hash && b.hash) return a.hash !== b.hash
  if (added.length || removed.length || [...oldNames].some(([k, v]) => v.kind !== newNames.get(k)?.kind))
    return true
  if (Array.isArray(a.unresolved) && Array.isArray(b.unresolved) && !sameSet(previous, missing))
    return true
  if (!sameSet(old.evidence.get(path) ?? new Map(), current.evidence.get(path) ?? new Map())) return true
  return ['size', 'lines'].some((k) => a[k] != null && b[k] != null && a[k] !== b[k])
}

/** Compare two Lattice snapshots. Neither input is modified. */
export function reviewChanges(before, after) {
  const old = prepare(before),
    current = prepare(after)
  const totals = {
    changes: 0,
    added: 0,
    modified: 0,
    deleted: 0,
    affected: 0,
    tests: 0,
    findings: 0,
    high: 0,
    medium: 0,
    info: 0,
    addedEdges: 0,
    removedEdges: 0,
  }
  const buckets = { high: [], medium: [], info: [] }
  const changes = [],
    warnings = []
  let partial = false,
    noHash = false,
    abbreviated = false
  const add = (severity, kind, path, version, message, extra = {}, line) => {
    totals[severity]++
    totals.findings++
    if (buckets[severity].length >= rowLimit) return
    const finding = { severity, kind, path, version, message, ...extra }
    if (line) finding.line = line
    buckets[severity].push(finding)
  }
  const paths = ordered(new Set([...old.files.keys(), ...current.files.keys()]))
  for (const path of paths) {
    const a = old.files.get(path),
      b = current.files.get(path)
    const exportsKnown = (!a || Array.isArray(a.symbols)) && (!b || Array.isArray(b.symbols))
    const refsKnown = (!a || Array.isArray(a.unresolved)) && (!b || Array.isArray(b.unresolved))
    if (!exportsKnown || !refsKnown) partial = true
    if (a && b && (!a.hash || !b.hash)) noHash = true
    const previous = refsKnown ? unresolved(a) : new Map()
    const missing = refsKnown ? unresolved(b) : new Map()
    for (const specifier of ordered(missing.keys())) {
      if (previous.has(specifier)) continue
      add(
        'high',
        'unresolved',
        path,
        'after',
        '新增未解析的本地引用 ' + specifier + '，请检查路径和解析配置。',
        { specifier },
        missing.get(specifier)
      )
    }
    const oldNames = exportsKnown ? publicNames(a) : new Map()
    const newNames = exportsKnown ? publicNames(b) : new Map()
    const added = ordered([...newNames.keys()].filter((name) => !oldNames.has(name)))
    const removed = ordered([...oldNames.keys()].filter((name) => !newNames.has(name)))
    const renames = []
    if (a && b) {
      if (!modified(path, old, current, a, b, added, removed, oldNames, newNames, previous, missing))
        continue
      // Only suggest a rename in the unambiguous one-out/one-in case.
      if (added.length === 1 && removed.length === 1) {
        const from = removed[0],
          to = added[0]
        const kind = oldNames.get(from).kind
        if (kind && kind === newNames.get(to).kind && from !== 'default' && to !== 'default') {
          renames.push({ from, to })
        }
      }
      const consumer = current.graph.incoming.get(path).find((p) => p !== path)
      const evidence = consumer ? current.evidence.get(consumer).get(path) : null
      for (const name of removed) {
        const candidate = renames[0]?.to
        const hint = candidate ? '新增同类导出 ' + candidate + '，可能发生了重命名。' : ''
        const note = consumer ? '仍有文件直接引用此模块，请核对使用方。' : '请核对项目外使用方。'
        const detail = { name }
        if (candidate) detail.candidate = candidate
        if (evidence) detail.evidence = evidence
        add(
          consumer ? 'high' : 'medium',
          'removed-export',
          path,
          'before',
          '导出 ' + name + ' 已移除。' + hint + note,
          detail,
          oldNames.get(name).line
        )
      }
      for (const name of ordered(newNames.keys())) {
        const from = oldNames.get(name)?.kind,
          to = newNames.get(name).kind
        if (from && to && from !== to)
          add(
            'medium',
            'changed-export-kind',
            path,
            'after',
            '导出 ' + name + ' 的声明类型从 ' + from + ' 变为 ' + to + '。',
            { name, from, to },
            newNames.get(name).line
          )
      }
    }
    const status = !a ? 'added' : !b ? 'deleted' : 'modified'
    if (added.length > symbolLimit || removed.length > symbolLimit) abbreviated = true
    changes.push({
      path,
      status,
      addedExports: added.slice(0, symbolLimit),
      removedExports: removed.slice(0, symbolLimit),
      renames,
    })
    totals[status]++
  }
  const relocated = moves(changes, old, current)
  for (const { path, status } of changes) {
    if (status !== 'deleted') continue
    const candidate = relocated.get(path)
    const consumer = old.graph.incoming.get(path).find((p) => current.files.has(p))
    const detail = consumer ? { evidence: old.evidence.get(consumer).get(path) } : {}
    if (candidate) {
      add(
        'info',
        'file-move',
        path,
        'before',
        '新增文件 ' + candidate + ' 的内容指纹相同，可能是移动或改名。',
        { ...detail, candidate }
      )
    } else {
      add(
        consumer ? 'medium' : 'info',
        'deleted-file',
        path,
        'before',
        consumer
          ? '文件已删除，基线中仍有引用方留在当前项目，请检查替代路径。'
          : '文件已删除，未找到保留的直接引用方。',
        detail
      )
    }
  }
  const dependencies = edgeChanges(old, current, totals, add)
  const seeds = new Set(changes.map((row) => row.path))
  const affected = impactRows(old, current, seeds)
  const tests = candidateTests(old, current, seeds, affected)
  const findings = severities.flatMap((level) =>
    buckets[level].sort((a, b) => compare(a.path, b.path) || compare(a.kind, b.kind))
  )
  totals.changes = changes.length
  totals.affected = affected.length
  totals.tests = tests.length
  const truncated =
    abbreviated ||
    ['changes', 'affected', 'tests', 'findings', 'addedEdges', 'removedEdges'].some(
      (k) => totals[k] > rowLimit
    ) ||
    findings.some((f) => f.memberCount > symbolLimit)
  if (before.warnings?.length || after.warnings?.length)
    warnings.push(
      '基线有 ' +
        (before.warnings?.length ?? 0) +
        ' 条扫描提示，当前有 ' +
        (after.warnings?.length ?? 0) +
        ' 条，索引可能不完整。'
    )
  if (partial) warnings.push('部分文件缺少符号或未解析引用记录，已跳过相应比较。')
  if (noHash) warnings.push('部分文件缺少内容指纹，只能比较索引中的结构信息。')
  if (truncated)
    warnings.push(
      '详细列表已截断，每类最多 ' +
        rowLimit +
        ' 条，单文件导出和循环组成员列表最多 ' +
        symbolLimit +
        ' 项。统计保留总量。'
    )
  return {
    changes: changes.slice(0, rowLimit),
    affected: affected.slice(0, rowLimit),
    tests: tests.slice(0, rowLimit),
    findings: findings.slice(0, rowLimit),
    dependencies,
    totals,
    warnings,
    truncated,
  }
}

const levels = { high: '优先核对', medium: '建议核对', info: '提示' }
const statusText = { added: '新增', modified: '修改', deleted: '删除' }
const versionLabel = (version) => (version === 'before' ? '基线' : '当前')
function code(text) {
  const escaped = String(text)
    .toWellFormed()
    .replace(
      /[\x00-\x1f\x7f-\x9f\x60<>\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g,
      (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')
    )
  return '\x60' + escaped + '\x60'
}
function site(path, line) {
  return code(lineNumber(line) ? path + ':' + line : path)
}
function showEdge(edge) {
  return site(edge.from, edge.line) + ' → ' + code(edge.to) + (edge.kind ? ' ' + code(edge.kind) : '')
}
function showFinding(row) {
  const evidence = row.evidence ? ' 引用位置 ' + showEdge(row.evidence) : ''
  return (
    '**' +
    levels[row.severity] +
    '** ' +
    versionLabel(row.version) +
    ' ' +
    site(row.path, row.line) +
    ' ' +
    code(row.message) +
    evidence
  )
}
function showChange(row) {
  const list = (label, items) => (items.length ? '　' + label + ' ' + items.map(code).join('、') : '')
  return (
    statusText[row.status] +
    ' ' +
    code(row.path) +
    list('移除导出', row.removedExports) +
    list('新增导出', row.addedExports)
  )
}
function showTest(row) {
  return (
    code(row.path) +
    '　' +
    code(row.reason) +
    (row.source && row.path !== row.source ? ' ' + code(row.source) : '') +
    (row.distance ? '，距离 ' + row.distance : '')
  )
}
function showImpact(row) {
  return (
    site(row.path, row.line) +
    ' → ' +
    code(row.via) +
    '（' +
    versionLabel(row.version) +
    '，距离 ' +
    row.distance +
    (row.distance > 1 ? '，变更文件 ' + code(row.source) : '') +
    '）'
  )
}

// Keep whole Markdown rows, including under tiny budgets. Round-robin allocation
// preserves at least some evidence in each section for large changes.
function render(header, sections, budget) {
  const groups = sections
    .filter(([, list]) => list.length)
    .map(([name, list, show]) => ({ name, list, show, lines: [], done: false }))
  if (header.length > budget) return budget ? '…' : ''
  let left = budget - header.length
  const history = []
  let omitted = false
  for (let i = 0; groups.some((g) => !g.done); i++) {
    for (const group of groups) {
      if (group.done) continue
      const { name, list, show, lines } = group
      const row = (i ? '' : '\n\n## ' + name) + '\n- ' + show(list[i])
      if (row.length > left) {
        omitted = true
        group.done = true
      } else {
        lines.push(row)
        left -= row.length
        history.push(lines)
        if (i + 1 === list.length) group.done = true
      }
    }
  }
  const marker = '\n\n… 已达到长度限制，部分详情已省略。'
  if (omitted) {
    while (history.length && left < marker.length) left += history.pop().pop().length
    if (left < marker.length) return budget ? '…' : ''
  }
  return header + groups.map((g) => g.lines.join('')).join('') + (omitted ? marker : '')
}

/** Format a review in Chinese. budget is the maximum number of UTF-16 units. */
export function reviewMarkdown(report, { budget = 16000 } = {}) {
  if (!Number.isSafeInteger(budget) || budget < 0) throw new RangeError('长度上限应为非负整数')
  const t = report.totals
  const header = [
    '# 变更审查',
    '',
    '新增 ' +
      t.added +
      '，修改 ' +
      t.modified +
      '，删除 ' +
      t.deleted +
      '。可能影响 ' +
      t.affected +
      ' 个其他文件，建议检查 ' +
      t.tests +
      ' 个测试文件。',
    '依赖新增 ' +
      t.addedEdges +
      ' 条，移除 ' +
      t.removedEdges +
      ' 条。优先核对 ' +
      t.high +
      ' 项，建议核对 ' +
      t.medium +
      ' 项，提示 ' +
      t.info +
      ' 项。',
    '',
    '依据静态引用推断。引用某个模块不代表使用了其中的特定导出。测试建议未经执行，实际覆盖范围需另行确认。',
  ].join('\n')
  return render(
    header,
    [
      ['注意事项', report.warnings, code],
      ['需要核对的变化', report.findings, showFinding],
      ['测试建议', report.tests, showTest],
      ['变更文件', report.changes, showChange],
      ['潜在影响', report.affected, showImpact],
      ['新增依赖（当前）', report.dependencies.added, showEdge],
      ['移除依赖（基线）', report.dependencies.removed, showEdge],
    ],
    budget
  )
}
