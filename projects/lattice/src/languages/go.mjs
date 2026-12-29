import path from 'node:path/posix'

function unquote(text) {
  if (!text) return
  if (text.startsWith('`')) return text.slice(1, -1)
  if (!text.startsWith('"')) return text
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

export function parseGo(root) {
  const imports = []
  const symbols = []
  let packageName
  function add(node, kind, owner) {
    if (!node?.isNamed || !node.text || node.text === '_') return
    symbols.push({
      name: owner ? owner + '.' + node.text : node.text,
      line: node.startPosition.row + 1,
      kind,
      exported: /^\p{Lu}/u.test(node.text),
    })
  }
  for (const statement of root.namedChildren) {
    if (statement.type === 'package_clause') packageName = statement.firstNamedChild?.text
    if (statement.type === 'import_declaration') {
      for (const spec of statement.descendantsOfType('import_spec')) {
        const node = spec.childForFieldName('path')
        const specifier = unquote(node?.text)
        if (specifier && !spec.hasError) imports.push({ specifier, kind: 'import', line: node.startPosition.row + 1 })
      }
    }
    if (statement.type === 'function_declaration') add(statement.childForFieldName('name'), 'function')
    if (statement.type === 'method_declaration') {
      const receiver = statement.childForFieldName('receiver')?.firstNamedChild?.childForFieldName('type')
      const owner = receiver?.text.replace(/^\*+/, '').split('[')[0]
      add(statement.childForFieldName('name'), 'method', owner)
    }
    if (statement.type === 'type_declaration') {
      for (const decl of statement.namedChildren) {
        const name = decl.childForFieldName('name')
        const type = decl.childForFieldName('type')
        const kind = { struct_type: 'struct', interface_type: 'interface' }[type?.type] ?? 'type'
        add(name, kind)
        if (kind === 'interface') {
          for (const method of type.namedChildren) {
            if (method.type === 'method_spec') add(method.childForFieldName('name'), 'method', name?.text)
          }
        }
      }
    }
    if (statement.type === 'var_declaration' || statement.type === 'const_declaration') {
      for (const decl of statement.namedChildren) {
        for (const name of decl.childrenForFieldName('name')) {
          add(name, statement.type === 'var_declaration' ? 'variable' : 'constant')
        }
      }
    }
  }
  return { imports, symbols, details: { packageName } }
}

export function goResolver(files, configs, warnings) {
  const modules = new Map()
  const prefixes = new Set()
  for (const [name, content] of configs) {
    if (path.basename(name) !== 'go.mod') continue
    const prefix = unquote(content.match(/^\s*module\s+([^\s]+)\s*(?:\/\/.*)?$/m)?.[1])
    if (!prefix) warnings.push(name + ' 未识别 module 声明，部分本地包可能列为外部依赖')
    else prefixes.add(prefix)
    modules.set(path.dirname(name), prefix)
  }
  function rootFor(dir) {
    for (let current = dir; ; current = path.dirname(current)) {
      if (modules.has(current)) return current
      if (current === '.') return
    }
  }
  const packages = new Map()
  const origins = new Map()
  for (const file of files) {
    const dir = path.dirname(file.path)
    const root = rootFor(dir)
    origins.set(file.path, root)
    const prefix = modules.get(root)
    const { packageName } = file.details
    if (!prefix || !packageName || packageName === 'main' || /_test\.go$/.test(file.path) ||
      /^[_.]/.test(path.basename(file.path))) continue
    const specifier = path.join(prefix, path.relative(root, dir))
    if (!packages.has(specifier)) packages.set(specifier, new Map())
    const candidates = packages.get(specifier)
    if (!candidates.has(root)) candidates.set(root, { names: new Set(), paths: [] })
    candidates.get(root).names.add(packageName)
    candidates.get(root).paths.push(file.path)
  }
  if (!prefixes.size && files.some(f => f.imports.length)) {
    warnings.push('缺少可识别的 go.mod，无法确定 Go 模块内的导入路径')
  }
  const reported = new Set()
  return (file, { specifier }) => {
    const candidates = packages.get(specifier)
    if (candidates) {
      const group = candidates.get(origins.get(file.path)) ?? (candidates.size === 1 && candidates.values().next().value)
      if (!group || group.names.size !== 1) {
        if (!reported.has(specifier)) warnings.push('Go 包名或模块根存在歧义，未建立依赖 ' + specifier)
        reported.add(specifier)
        return { missing: 'unresolved' }
      }
      // Go imports a package rather than a single definition. The graph
      // projects that reference onto each of its non-test source files.
      if (!group.paths.includes(file.path)) return { targets: group.paths }
      return { missing: 'unresolved' }
    }
    let name = specifier
    while (name && name !== '.') {
      if (prefixes.has(name)) return { missing: 'unresolved' }
      const end = name.lastIndexOf('/')
      if (end < 0) break
      name = name.slice(0, end)
    }
    return { missing: specifier.startsWith('.') ? 'unresolved' : 'external' }
  }
}
