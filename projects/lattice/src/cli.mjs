#!/usr/bin/env node
import { relative, resolve, sep } from 'node:path'
import { readFile } from 'node:fs/promises'
import { analyze, impact, shortestPath } from './analysis.mjs'
import { contextReport } from './context.mjs'
import { checkRules, parseRules } from './rules.mjs'
import { architecture } from './architecture.mjs'
import { endpoints } from './endpoints.mjs'
import { compareRevisions, decisionMarkdown } from './signals.mjs'
import { readSnapshot } from './snapshot.mjs'

const help = [
  'Lattice 2 · 本地 JS / TS / Python / Go / Rust 依赖分析',
  '',
  '用法  node src/cli.mjs [项目目录] [选项]',
  '',
  '  --impact <文件>       列出直接或间接依赖该文件的文件，以及最短距离',
  '  --route <起点> <终点>  沿导入方向查找最短路径',
  '  --context <文件>      生成用于交接的 Markdown 变更上下文，不包含源码正文',
  '  --review <基线>       与 HEAD 或已导出的索引 JSON 比较，生成 Markdown 审查报告',
  '  --history            查看 Git 变更、热点与共同修改的文件',
  '  --architecture       按顶层目录汇总语言分布与跨目录依赖',
  '  --http               检查 HTTP 客户端调用与服务端路由的匹配关系',
  '  --fail-on-risk       审查发现优先核对项或 HTTP 调用失去唯一匹配时返回 1',
  '  --budget <字符数>     Markdown 长度上限，按 UTF-16 计，上下文默认 12000，审查默认 16000',
  '  --rules <JSON 文件>   检查依赖边界，存在违规时返回退出码 1',
  '  --json               输出完整索引、图分析结果和所选查询的 JSON',
  '  --fail-on-cycle      发现循环依赖时返回退出码 1，参数或扫描错误返回 2',
  '  -h, --help           显示帮助',
  '',
  '项目目录默认使用当前目录。查询路径相对于项目目录，需带文件扩展名。',
  '规则和索引 JSON 路径相对于命令执行目录。文档见 docs/rules.md 和 docs/review.md。',
  '静态分析包含类型引用和可解析的动态导入。循环依赖按强连通分量分组。',
  '',
  '示例  node src/cli.mjs . --impact src/analysis.mjs',
  '      node src/cli.mjs . --route src/cli.mjs src/analysis.mjs --json',
  '      node src/cli.mjs . --context src/analysis.mjs --budget 4000',
  '      node src/cli.mjs . --rules ./lattice.rules.json --json',
  '      node src/cli.mjs . --review HEAD --fail-on-risk',
  '      node src/cli.mjs . --review ./baseline.json --history --architecture --http --json',
].join('\n')

function parseArgs(args) {
  const options = {}
  let root
  let positionalOnly = false
  function setRoot(value) {
    if (root !== undefined) throw new Error('只能指定一个项目目录')
    root = value
  }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (positionalOnly) {
      setRoot(arg)
      continue
    }
    function file() {
      const value = args[++i]
      if (!value || value.startsWith('-')) throw new Error(arg + ' 缺少文件路径')
      return value
    }
    switch (arg) {
      case '--':
        positionalOnly = true
        break
      case '--help':
      case '-h':
        return { help: true }
      case '--json':
        options.json = true
        break
      case '--fail-on-cycle':
        options.failOnCycle = true
        break
      case '--fail-on-risk':
        options.failOnRisk = true
        break
      case '--review':
        if (options.review) throw new Error('--review 只能使用一次')
        options.review = file()
        break
      case '--history':
      case '--architecture':
      case '--http':
        options[arg.slice(2)] = true
        break
      case '--rules':
        if (options.rulesFile) throw new Error('--rules 只能使用一次')
        options.rulesFile = file()
        break
      case '--context':
        if (options.context) throw new Error('--context 只能使用一次')
        options.context = file()
        break
      case '--budget': {
        if (options.budget !== undefined) throw new Error('--budget 只能使用一次')
        const value = args[++i]
        if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
          throw new Error('--budget 需要非负整数')
        }
        options.budget = Number(value)
        break
      }
      case '--impact':
        if (options.impact) throw new Error('--impact 只能使用一次')
        options.impact = file()
        break
      case '--route':
        if (options.route) throw new Error('--route 只能使用一次')
        options.route = [file(), file()]
        break
      default:
        if (arg.startsWith('-')) throw new Error('未知选项 ' + arg)
        setRoot(arg)
    }
  }
  if (options.failOnRisk && !options.review) throw new Error('--fail-on-risk 需要搭配 --review 使用')
  if (options.budget !== undefined && !options.context && !options.review)
    throw new Error('--budget 需要搭配 --context 或 --review 使用')
  const markdown = options.context || options.review
  if (
    markdown &&
    !options.json &&
    ((options.context && options.review) ||
      options.impact ||
      options.route ||
      options.history ||
      options.architecture ||
      options.http)
  ) {
    throw new Error('合并 Markdown 与其他查询时请指定 --json')
  }
  options.root = resolve(root ?? '.')
  return options
}

async function buildReport(snapshot, options) {
  const graph = analyze(snapshot)
  const summary = {
    fileCount: graph.incoming.size,
    linkCount: graph.linkCount,
    cycleGroupCount: graph.cycles.length,
    unresolvedCount: snapshot.files.reduce((total, file) => total + file.unresolved.length, 0),
    warningCount: snapshot.warnings.length,
  }
  const report = {
    ...snapshot,
    summary,
    hubs: graph.hubs.map((path) => ({ path, count: graph.incoming.get(path).length })),
    cycles: graph.cycles,
  }
  function indexedPath(value) {
    const absolute = resolve(options.root, value.replaceAll('\\', '/'))
    const path = relative(options.root, absolute).split(sep).join('/')
    if (graph.outgoing.has(path)) return path
    const suggestion = graph.hubs.find((name) => name.toLowerCase() === path.toLowerCase())
    throw new Error('未索引文件 ' + value + (suggestion ? '，请检查大小写 ' + suggestion : ''))
  }
  if (options.impact) {
    report.impactTarget = indexedPath(options.impact)
    report.impact = impact(graph, report.impactTarget)
  }
  if (options.route) {
    report.routeEndpoints = options.route.map(indexedPath)
    report.route = shortestPath(graph, ...report.routeEndpoints)
  }
  if (options.context) {
    report.contextTarget = indexedPath(options.context)
    report.context = contextReport(snapshot, graph, report.contextTarget, { budget: options.budget })
  }
  if (options.architecture) report.architecture = architecture(snapshot)
  if (options.http) report.http = endpoints(snapshot)
  if (options.history || options.review) {
    const { historyReport, headSnapshot } = await import('./history.mjs')
    const history =
      options.history || options.review === 'HEAD' ? await historyReport(options.root, snapshot) : null
    if (options.history) report.history = history
    if (options.review) {
      let baseline
      if (options.review === 'HEAD') {
        const head = await headSnapshot(options.root)
        if (!head.snapshot) throw new Error('无法读取 HEAD 基线。' + head.warnings.join(' '))
        if (history.available && history.head !== head.head)
          throw new Error('审查期间 HEAD 已变更，请重试')
        baseline = { ...head.snapshot, warnings: head.warnings }
        report.reviewHead = head.head
      } else {
        try {
          baseline = readSnapshot(await readFile(options.review, 'utf8'))
        } catch (error) {
          throw new Error('无法加载审查基线 ' + options.review + '  ' + error.message)
        }
      }
      report.review = compareRevisions(baseline, snapshot, history)
      if (!options.json || options.budget !== undefined) {
        report.reviewMarkdown = decisionMarkdown(report.review, { budget: options.budget })
      }
    }
  }
  if (options.rules) {
    Object.assign(report, checkRules(snapshot, graph, options.rules))
    summary.ruleCount = options.rules.length
    summary.violationCount = report.violations.length
  }
  return report
}

// Escape controls in filenames and warnings from the scanned directory.
function display(value) {
  return value.replace(
    /[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g,
    (char) => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0')
  )
}

function formatRules({ summary, violations, ruleWarnings }) {
  const lines = ['架构检查  ' + summary.ruleCount + ' 条规则  ·  ' + violations.length + ' 项违规']
  for (const warning of ruleWarnings) lines.push('  提示  ' + display(warning))
  for (const violation of violations) {
    const { rule, steps, omittedSteps, from, to, distance } = violation
    lines.push(
      '  [' + display(rule) + '] ' + display(from) + ' → ' + display(to) + '（' + distance + ' 步）'
    )
    for (const [index, step] of steps.entries()) {
      if (omittedSteps && index === steps.length - 1) lines.push('    … 省略 ' + omittedSteps + ' 步')
      lines.push(
        '    ' +
          display(step.from) +
          ':' +
          step.line +
          '  ' +
          display(step.kind) +
          ' → ' +
          display(step.to)
      )
    }
  }
  if (violations.length) lines.push('请移除越界引用，或将所需逻辑提取到允许共享的模块。')
  return lines.join('\n')
}

function format(report) {
  const { summary, files, hubs, cycles, route, warnings } = report
  const lines = [
    'Lattice  ·  ' +
      summary.fileCount +
      ' 个文件  ·  ' +
      summary.linkCount +
      ' 条依赖  ·  ' +
      summary.cycleGroupCount +
      ' 组循环  ·  ' +
      summary.unresolvedCount +
      ' 个未解析引用',
  ]
  if (hubs[0]?.count) {
    lines.push('', '被直接依赖最多的文件（前 10）')
    for (const { path, count } of hubs.slice(0, 10)) {
      if (!count) break
      lines.push('  ' + String(count).padStart(4) + '  ' + display(path))
    }
  }
  if (cycles.length) {
    lines.push('', '循环依赖组（组内互相可达，含类型引用）')
    cycles.forEach((members, i) =>
      lines.push('  ' + (i + 1) + '. ' + members.map(display).join('  ·  '))
    )
  }
  if (report.impact) {
    lines.push(
      '',
      '变更影响  ' + display(report.impactTarget) + '  →  ' + report.impact.length + ' 个文件'
    )
    for (const { path, distance, via } of report.impact) {
      lines.push('  ' + distance + ' 层  ' + display(path) + '  →  ' + display(via))
    }
  }
  if (route) {
    lines.push('', '最短依赖路径  ' + report.routeEndpoints.map(display).join('  →  '))
    lines.push(route.length ? '  ' + route.map(display).join('  →  ') : '  无可达路径')
  }
  if (report.architecture) {
    const { languages, totals, groups, connections, cycles } = report.architecture
    lines.push(
      '',
      '目录架构  ' +
        totals.groups +
        ' 个分组  ·  ' +
        totals.crossing +
        ' 条跨目录依赖  ·  ' +
        cycles.length +
        ' 组目录循环'
    )
    lines.push('  ' + languages.map((l) => display(l.name) + ' ' + l.files + ' 个文件').join('  ·  '))
    for (const group of groups) {
      lines.push(
        '  ' +
          display(group.path) +
          '  ' +
          group.files +
          ' 个文件  ·  传入 ' +
          group.incoming +
          '  ·  传出 ' +
          group.outgoing
      )
    }
    for (const item of connections.filter((c) => c.from !== c.to).slice(0, 20)) {
      lines.push('  ' + display(item.from) + ' → ' + display(item.to) + '  ' + item.count + ' 条依赖')
    }
  }
  if (report.http) {
    const { matches, totals, limited } = report.http
    lines.push(
      '',
      'HTTP  ' +
        totals.clients +
        ' 个调用  ·  ' +
        totals.servers +
        ' 个路由  ·  唯一匹配 ' +
        totals.matched +
        '  ·  未匹配 ' +
        totals.missing +
        '  ·  多个匹配 ' +
        totals.ambiguous
    )
    const labels = { matched: '匹配', ambiguous: '多个匹配', method: '方法不同', missing: '未匹配' }
    for (const { call, status, targets } of matches) {
      const sites = targets.map((t) => display(t.path) + ':' + t.line)
      lines.push(
        '  [' +
          labels[status] +
          '] ' +
          display(call.method) +
          ' ' +
          display(call.pattern) +
          '  ' +
          display(call.path) +
          ':' +
          call.line +
          (sites.length ? ' → ' + sites.join('、') : '')
      )
    }
    if (limited) lines.push('  已达到匹配上限，结果可能不完整。')
  }
  if (report.history) {
    const h = report.history
    lines.push(
      '',
      'Git 历史  ' +
        (h.available
          ? display(h.branch) + '  ' + h.head.slice(0, 10) + '  ·  ' + h.commits.length + ' 次提交'
          : display(h.reason))
    )
    for (const row of h.changes) lines.push('  ' + row.status + '  ' + display(row.path))
    if (h.hotspots.length) lines.push('  频繁修改的文件（前 10）')
    for (const row of h.hotspots.slice(0, 10))
      lines.push('  ' + row.commits + ' 次  ' + display(row.path))
    if (h.pairs.length) lines.push('  共同修改的文件（前 10）')
    for (const row of h.pairs.slice(0, 10))
      lines.push('  ' + row.together + ' 次  ' + display(row.a) + ' + ' + display(row.b))
    for (const warning of h.warnings) lines.push('  提示  ' + display(warning))
  }
  if (summary.unresolvedCount) {
    lines.push('', '未解析引用')
    for (const file of files) {
      if (file.unresolved.length)
        lines.push('  ' + display(file.path) + '  →  ' + file.unresolved.map(display).join(', '))
    }
  }
  if (warnings.length) lines.push('', '扫描提示', ...warnings.map((warning) => '  ' + display(warning)))
  if (report.violations) lines.push('', formatRules(report))
  return lines.join('\n')
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) return console.log(help)
  if (options.rulesFile) {
    try {
      options.rules = parseRules(await readFile(options.rulesFile, 'utf8'))
    } catch (error) {
      throw new Error('无法加载规则 ' + options.rulesFile + '  ' + error.message)
    }
  }
  const { indexProject } = await import('./indexer.mjs')
  const report = await buildReport(await indexProject(options.root), options)
  if (options.json) console.log(JSON.stringify(report))
  else if (options.context || options.review) {
    process.stdout.write(options.review ? report.reviewMarkdown : report.context)
    if (report.violations) console.error(formatRules(report))
  } else console.log(format(report))
  const risk = options.failOnRisk && (report.review.decision.high || report.review.decision.contracts)
  if (risk || (options.failOnCycle && report.cycles.length) || report.violations?.length)
    process.exitCode = 1
}

try {
  await main()
} catch (error) {
  console.error('Lattice  ' + display(error.message ?? String(error)) + '\n使用 --help 查看用法')
  process.exitCode = 2
}
