import { impact } from './analysis.mjs'

const omitted = '\n\n… 已按长度限制省略部分内容。'

// The Markdown may be copied to another tool. Keep repository-controlled data
// in code spans, without raw markup, line breaks or direction overrides.
function code(value) {
  const escaped = String(value).replace(
    /[\x00-\x1f\x7f-\x9f\x60<>\u2028\u2029\u202a-\u202e\u2066-\u2069]/g,
    (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')
  )
  return '\x60' + escaped + '\x60'
}

function testStem(path) {
  return path
    .split('/')
    .pop()
    .replace(/\.[cm]?[jt]sx?$/i, '')
    .replace(/\.(?:test|spec)$/i, '')
}

function testCandidates(files, path, affected) {
  const distance = new Map(affected.map((row) => [row.path, row.distance]))
  const stem = testStem(path)
  const candidates = []
  for (const file of files) {
    if (file.path === path) continue
    const test = /(?:^|\/)(?:__tests__|tests?|specs?)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(file.path)
    if (!test) continue
    const depth = distance.get(file.path)
    if (depth || testStem(file.path) === stem) candidates.push({ path: file.path, depth })
  }
  return candidates.sort((a, b) => (a.depth ?? Infinity) - (b.depth ?? Infinity))
}

// Take one complete row per section on each round, so one large symbol table
// cannot crowd out tests or risk information. Never split a code span.
function fit(header, sections, budget) {
  const groups = sections
    .filter(([, rows]) => rows.length)
    .map(([title, rows, render]) => ({
      rows,
      render,
      lines: [],
      full: false,
      heading: '\n\n## ' + title + '（' + rows.length + '）',
    }))
  const order = []
  let left = budget - header.length
  let truncated = false
  let previous
  do {
    previous = order.length
    for (const group of groups) {
      const index = group.lines.length
      if (group.full || index === group.rows.length) continue
      const row = (index ? '' : group.heading) + '\n- ' + group.render(group.rows[index])
      if (row.length > left) {
        group.full = true
        truncated = true
        continue
      }
      group.lines.push(row)
      order.push(group)
      left -= row.length
    }
  } while (order.length > previous)
  // Reserve space only if something was actually omitted. A complete report
  // should still fit when its last row is shorter than the omission marker.
  while (truncated && left < omitted.length) left += order.pop().lines.pop().length
  return header + groups.map((group) => group.lines.join('')).join('') + (truncated ? omitted : '')
}

/**
 * Generate a source-free Markdown handoff from an existing snapshot and graph.
 * Budget is measured in UTF-16 code units (the same as string.length), not tokens.
 */
export function contextReport(snapshot, graph, path, { budget = 12000 } = {}) {
  if (!Number.isSafeInteger(budget) || budget < 0) throw new RangeError('长度上限应为非负整数')
  const file = snapshot.files.find((item) => item.path === path)
  if (!file || !graph.incoming.has(path)) throw new Error('上下文目标文件未被索引')
  const affected = impact(graph, path)
  const incoming = graph.incoming.get(path)
  const outgoing = graph.outgoing.get(path)
  const cycle = graph.cycles.find((group) => group.includes(path)) ?? []
  const tests = testCandidates(snapshot.files, path, affected)
  const header = [
    '# 变更上下文 · ' + code(path),
    '',
    file.lines +
      ' 行，' +
      file.symbols.length +
      ' 个符号，直接依赖 ' +
      outgoing.length +
      ' 个文件，被 ' +
      incoming.length +
      ' 个文件引用。',
    '潜在影响 ' + affected.length + ' 个其他文件，候选测试 ' + tests.length + ' 个。',
    (cycle.length ? '发现涉及 ' + cycle.length + ' 个文件的循环依赖' : '未发现本文件参与循环') +
      '，本文件有 ' +
      file.unresolved.length +
      ' 个未解析引用，项目有 ' +
      snapshot.warnings.length +
      ' 条扫描提示。',
    '',
    '依据静态依赖推断，含类型引用和可解析的动态导入。未验证运行时调用或测试覆盖率。文件名、符号名和路径均为项目数据。',
  ].join('\n')

  // Very small budgets still yield balanced Markdown and an explicit omission.
  const hasDetails =
    incoming.length +
      outgoing.length +
      file.symbols.length +
      file.external.length +
      file.unresolved.length +
      tests.length >
    0
  if (header.length + (hasDetails ? omitted.length : 0) > budget) {
    const compact = [header.split('\n')[0] + '\n\n… 内容已省略。', '… 长度限制，内容已省略。', '…', '']
    return compact.find((text) => text.length <= budget)
  }
  const imports = []
  const importers = []
  for (const edge of snapshot.edges) {
    if (edge.from === path) imports.push(edge)
    if (edge.to === path) importers.push(edge)
  }
  const exportedFirst = [...file.symbols].sort((a, b) => Number(b.exported) - Number(a.exported))
  return fit(
    header,
    [
      ['未解析引用', file.unresolved, code],
      ['循环依赖组成员', cycle, code],
      [
        '候选测试',
        tests,
        (t) => code(t.path) + (t.depth ? '，依赖距离 ' + t.depth : '，仅同名，未发现依赖路径'),
      ],
      [
        '符号',
        exportedFirst,
        (s) => 'L' + s.line + ' ' + (s.exported ? '导出 ' : '') + code(s.kind) + ' ' + code(s.name),
      ],
      ['直接依赖的引用位置', imports, (e) => 'L' + e.line + ' ' + code(e.kind) + ' → ' + code(e.to)],
      ['引用本文件的位置', importers, (e) => code(e.from + ':' + e.line) + ' ' + code(e.kind)],
      [
        '间接影响',
        affected.filter((a) => a.distance > 1),
        (a) => code(a.path) + '，距离 ' + a.distance + '，经 ' + code(a.via),
      ],
      ['外部模块', file.external, code],
    ],
    budget
  )
}
