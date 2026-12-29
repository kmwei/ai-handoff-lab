import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, readdir, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import ignore from 'ignore'
import ts from 'typescript'
import { createResolver } from './resolver.mjs'
import { languageOf, parseExtra, extraResolvers } from './languages/index.mjs'
import { scanContracts } from './contracts.mjs'

const excluded = new Set([
  '.git',
  '.svn',
  '.hg',
  '.next',
  '.nuxt',
  '.output',
  '.cache',
  '.parcel-cache',
  '.yarn',
  '.pnpm-store',
  '.turbo',
  '.vite',
  '.svelte-kit',
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  '.venv',
  'venv',
  '.tox',
  '.nox',
  '.mypy_cache',
  '.pytest_cache',
  '__pycache__',
  'site-packages',
  'target',
  'vendor',
])
const settingsFile = /^(?:(?:package|[jt]sconfig(?:\..+)?)\.json|go\.mod|pyproject\.toml|Cargo\.toml)$/i
const MiB = 1024 * 1024

export const isSourceFile = name => Boolean(languageOf(name))
export const isExcludedDirectory = name => excluded.has(name)
export const isSettingsFile = name => name === '.gitignore' || settingsFile.test(name)

// Bound the actual read as well as checking file size. A file may grow or be
// replaced between directory traversal and opening it.
async function readLimited(root, relative, limit) {
  const filename = path.join(root, relative)
  if ((await realpath(filename)) !== filename) throw new Error('路径已变更')
  const file = await open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size > limit) return null
    const buffer = Buffer.allocUnsafe(info.size)
    let offset = 0
    while (offset < info.size) {
      const { bytesRead } = await file.read(buffer, offset, info.size - offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    return buffer.subarray(0, offset)
  } finally {
    await file.close()
  }
}

function scanSymbolsAndImports(source) {
  const symbols = []
  const imports = []
  const localExports = new Set()
  const lineOf = (node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
  const add = (node, name, kind, exported) => {
    if (name) symbols.push({ name, kind, line: lineOf(node), exported })
  }
  const reference = (node, spec, kind) => {
    if (spec && ts.isStringLiteralLike(spec) && spec.text) {
      imports.push({ specifier: spec.text, line: lineOf(node), kind })
    }
  }
  const nameOf = (node) => node.name?.text ?? 'default'
  const valueKind = (expr) => {
    if (expr && (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr))) return 'function'
    if (expr && ts.isClassExpression(expr)) return 'class'
    return 'variable'
  }
  function binding(name, kind, exported) {
    if (ts.isIdentifier(name)) add(name, name.text, kind, exported)
    else
      for (const member of name.elements) {
        if (ts.isBindingElement(member)) binding(member.name, 'variable', exported)
      }
  }
  for (const node of source.statements) {
    const exported = !!node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    if (ts.isVariableStatement(node)) {
      for (const decl of node.declarationList.declarations) {
        binding(decl.name, valueKind(decl.initializer), exported)
      }
    } else if (ts.isFunctionDeclaration(node)) {
      add(node, nameOf(node), 'function', exported)
    } else if (ts.isClassDeclaration(node)) {
      const owner = nameOf(node)
      add(node, owner, 'class', exported)
      for (const member of node.members) {
        if (ts.isMethodDeclaration(member) && member.name.text) {
          add(member, owner + '.' + member.name.text, 'method', false)
        }
      }
    } else if (ts.isInterfaceDeclaration(node)) {
      add(node, nameOf(node), 'interface', exported)
    } else if (ts.isEnumDeclaration(node)) {
      add(node, nameOf(node), 'enum', exported)
    } else if (ts.isTypeAliasDeclaration(node)) {
      add(node, nameOf(node), 'type', exported)
    } else if (ts.isModuleDeclaration(node)) {
      add(node, nameOf(node), 'namespace', exported)
    } else if (ts.isExportAssignment(node)) {
      if (ts.isIdentifier(node.expression)) localExports.add(node.expression.text)
      else add(node, 'default', valueKind(node.expression), true)
    } else if (
      ts.isExportDeclaration(node) &&
      node.exportClause &&
      ts.isNamedExports(node.exportClause)
    ) {
      for (const item of node.exportClause.elements) {
        if (!node.moduleSpecifier) localExports.add((item.propertyName ?? item.name).text)
        if (node.moduleSpecifier || item.propertyName) add(item, item.name.text, 'export', true)
      }
    } else if (
      ts.isExpressionStatement(node) &&
      ts.isBinaryExpression(node.expression) &&
      node.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ) {
      const { left, right } = node.expression
      const lhs = left.getText(source)
      if (lhs === 'module.exports') {
        if (ts.isIdentifier(right)) localExports.add(right.text)
        else if (ts.isObjectLiteralExpression(right)) {
          for (const item of right.properties) {
            if (ts.isShorthandPropertyAssignment(item)) localExports.add(item.name.text)
            else add(item, item.name?.text, 'export', true)
          }
        } else add(left, 'default', valueKind(right), true)
      } else if (/^(?:module\.)?exports\.[\w$]+$/.test(lhs)) {
        add(left, left.name?.text, valueKind(right), true)
      }
    }
  }
  for (const symbol of symbols) {
    if (localExports.has(symbol.name)) symbol.exported = true
  }
  // Import calls and import types can be nested inside any declaration.
  const typeOnly = (clause) =>
    clause?.elements?.length && clause.elements.every((item) => item.isTypeOnly)
  function visit(node) {
    if (ts.isImportDeclaration(node)) {
      const c = node.importClause
      const types = c?.isTypeOnly || (!c?.name && typeOnly(c?.namedBindings))
      reference(node, node.moduleSpecifier, types ? 'type' : 'import')
    } else if (ts.isExportDeclaration(node)) {
      reference(
        node,
        node.moduleSpecifier,
        node.isTypeOnly || typeOnly(node.exportClause) ? 'type' : 'export'
      )
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      reference(node, node.moduleReference.expression, node.isTypeOnly ? 'type' : 'require')
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      reference(node, node.argument.literal, 'type')
    } else if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      ['Worker', 'SharedWorker'].includes(node.expression.text)
    ) {
      const url = node.arguments?.[0]
      if (
        url &&
        ts.isNewExpression(url) &&
        ts.isIdentifier(url.expression) &&
        url.expression.text === 'URL' &&
        url.arguments?.[1]?.getText(source) === 'import.meta.url'
      ) {
        reference(node, url.arguments[0], 'dynamic')
      }
    } else if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword)
        reference(node, node.arguments[0], 'dynamic')
      else if (ts.isIdentifier(node.expression) && node.expression.text === 'require') {
        reference(node, node.arguments[0], 'require')
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return { symbols, imports }
}

/**
 * Parse one source at a time, retaining only declarations and import locations.
 * Resolve imports afterwards so skipped or unreadable files never create edges.
 * Optionally reuse a per-project Map across scans. Content hashes invalidate
 * edited files while imports are always resolved against the current file set.
 */
export async function indexProject(
  root,
  { maxFiles = 10_000, maxFileBytes = 2 * MiB, maxTotalBytes = 128 * MiB, maxEdges = 250_000, cache } = {}
) {
  const base = await realpath(root)
  if (!(await stat(base)).isDirectory()) throw new Error('项目路径应为目录')
  const files = []
  const edges = []
  const warnings = []
  const configs = new Map()
  let total = 0
  let configBytes = 0
  let truncated = false

  async function settings(relative) {
    try {
      const bytes = await readLimited(base, relative, Math.min(MiB, 16 * MiB - configBytes))
      if (!bytes) warnings.push(relative + ' 超出配置读取上限，已跳过')
      else {
        configBytes += bytes.length
        return bytes.toString('utf8')
      }
    } catch (error) {
      warnings.push(relative + ' 读取失败 ' + (error.code ?? ''))
    }
  }
  async function scan(relative, read) {
    if (files.length >= maxFiles || total >= maxTotalBytes) {
      warnings.push('索引已达到文件数或总大小上限，其余文件已跳过')
      truncated = true
      return
    }
    try {
      if (read.status === 'rejected') throw read.reason
      const buffer = read.value
      if (!buffer || total + buffer.length > maxTotalBytes) {
        warnings.push(relative + ' 超出单文件或剩余容量上限，已跳过')
        return
      }
      total += buffer.length
      const digest = createHash('sha256').update(buffer).digest('hex')
      const language = languageOf(relative)
      let parsed = cache?.get(relative)
      if (parsed?.digest !== digest) {
        const text = buffer.toString('utf8')
        if (language === 'JavaScript' || language === 'TypeScript') {
          const source = ts.createSourceFile(relative, text, ts.ScriptTarget.Latest)
          const error = source.parseDiagnostics[0]
          parsed = {
            errorLine: error && source.getLineAndCharacterOfPosition(error.start ?? 0).line + 1,
            lines: source.getLineStarts().length - Number(!text || /[\r\n\u2028\u2029]$/.test(text)),
            ...scanSymbolsAndImports(source),
          }
        } else {
          parsed = await parseExtra(language, text)
        }
        parsed.digest = digest
        try {
          parsed.http = scanContracts(text, language)
        } catch {
          parsed.contractError = true
        }
        cache?.set(relative, parsed)
      }
      if (parsed.errorLine)
        warnings.push(relative + ' 第 ' + parsed.errorLine + ' 行有语法错误，索引可能不完整')
      if (parsed.contractError) warnings.push(relative + ' HTTP 接口扫描失败')
      files.push({
        path: relative,
        language,
        http: parsed.http ?? [],
        size: buffer.length,
        hash: digest.slice(0, 16),
        lines: parsed.lines,
        symbols: parsed.symbols,
        imports: parsed.imports,
        details: parsed.details,
      })
    } catch (error) {
      warnings.push(relative + ' 读取或解析失败 ' + (error.code ?? ''))
    }
  }
  // Overlap file I/O in small batches. Parsing stays in sorted traversal
  // order so limits, warnings, and snapshots are deterministic.
  const pending = []
  async function flush() {
    const limit = Math.min(maxFileBytes, maxTotalBytes - total)
    const results = await Promise.allSettled(pending.map((name) => readLimited(base, name, limit)))
    for (let i = 0; i < pending.length && !truncated; i++) await scan(pending[i], results[i])
    pending.length = 0
  }
  async function walk(prefix, inherited) {
    let entries
    try {
      entries = await readdir(path.join(base, prefix), { withFileTypes: true })
    } catch (error) {
      if (!prefix) throw error
      warnings.push(prefix + ' 无法访问 ' + (error.code ?? ''))
      return
    }
    let filters = inherited
    if (entries.some((entry) => entry.name === '.gitignore' && entry.isFile())) {
      const rules = await settings(prefix + '.gitignore')
      if (rules === undefined) return // Never expose unintentionally ignored files.
      filters = [
        ...filters,
        { prefix, matcher: ignore({ ignorecase: process.platform === 'win32' }).add(rules) },
      ]
    }
    // Read aliases before source traversal can hit a count/byte cap.
    entries.sort(
      (a, b) =>
        Number(settingsFile.test(b.name)) - Number(settingsFile.test(a.name)) ||
        (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    )
    for (const entry of entries) {
      if (truncated) return
      if (entry.isSymbolicLink()) continue
      const directory = entry.isDirectory()
      if (directory && excluded.has(entry.name)) continue
      if (
        !directory &&
        (!entry.isFile() || !(languageOf(entry.name) || settingsFile.test(entry.name)))
      )
        continue
      const relative = prefix + entry.name + (directory ? '/' : '')
      let skip = false
      for (const filter of filters) {
        const match = filter.matcher.test(relative.slice(filter.prefix.length))
        if (match.ignored || match.unignored) skip = match.ignored
      }
      if (skip) continue
      if (directory) await walk(relative, filters)
      else if (settingsFile.test(entry.name)) {
        const content = await settings(relative)
        if (content !== undefined) configs.set(relative, content)
      } else {
        pending.push(relative)
        if (pending.length === 8 || files.length + pending.length >= maxFiles) await flush()
      }
    }
  }
  await walk('', [])
  if (pending.length) await flush()
  if (cache) {
    const present = new Set(files.map((file) => file.path))
    for (const name of cache.keys()) if (!present.has(name)) cache.delete(name)
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const resolve = createResolver(files.filter(f => f.language === 'JavaScript' || f.language === 'TypeScript'), configs, warnings)
  const languages = extraResolvers(files, configs, warnings)
  let edgeLimit = false
  for (const file of files) {
    const missing = { external: new Set(), unresolved: new Set() }
    const resolver = languages.get(file.language)
    for (const ref of file.imports) {
      const { specifier, line, kind } = ref
      try {
        const result = resolver ? resolver(file, ref) : resolve(file.path, specifier)
        if (result.missing) missing[result.missing].add(result.specifier ?? specifier)
        else for (const to of result.targets ?? [result.target]) {
          if (edges.length >= maxEdges) {
            if (!edgeLimit) warnings.push('静态依赖数量超出上限，其余依赖边已省略')
            edgeLimit = true
            break
          }
          edges.push({ from: file.path, to, line, kind })
        }
      } catch {
        missing.unresolved.add(specifier)
        warnings.push(file.path + ' 第 ' + line + ' 行的依赖解析失败')
      }
    }
    delete file.imports
    delete file.details
    file.external = [...missing.external]
    file.unresolved = [...missing.unresolved]
  }
  return { files, edges, warnings }
}
