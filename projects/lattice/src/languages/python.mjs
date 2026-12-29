import path from 'node:path/posix'

function importName(node) {
  const original = node.type === 'aliased_import' ? node.childForFieldName('name') : node
  return original?.text.replace(/\s+/g, '')
}

export function parsePython(root) {
  const imports = []
  const symbols = []
  const bindings = new Set()
  // Imports in a try block, a function or TYPE_CHECKING are still static
  // references. AST nodes exclude commented lines, docstrings and call strings.
  for (const statement of root.descendantsOfType(['import_statement', 'import_from_statement'])) {
    if (statement.hasError) continue
    const module = statement.childForFieldName('module_name')?.text.replace(/\s+/g, '')
    const names = statement.childrenForFieldName('name')
    const line = statement.startPosition.row + 1
    if (!names.length && module) imports.push({ specifier: module, line, kind: 'import' })
    for (const name of names) {
      if (!name?.isNamed) continue
      const member = importName(name)
      if (!member) continue
      const alias = name.childForFieldName('alias')?.text ?? member.split('.')[0]
      if (statement.parent?.type === 'module' && !(module === '.' && alias === member)) bindings.add(alias)
      imports.push({
        specifier: module ?? member,
        member: module ? member : undefined,
        group: statement.startIndex,
        line: module ? line : name.startPosition.row + 1,
        kind: 'import',
      })
    }
  }
  function add(name, kind, node, owner = '') {
    if (!name) return
    if (!owner) bindings.add(name)
    symbols.push({
      name: owner ? owner + '.' + name : name,
      kind,
      line: node.startPosition.row + 1,
      exported: !owner && !name.startsWith('_'),
    })
  }
  function assignment(node) {
    if (!node) return
    if (node.type === 'identifier') add(node.text, 'variable', node)
    else if (['pattern_list', 'tuple_pattern', 'list_pattern', 'list_splat_pattern'].includes(node.type)) {
      for (const item of node.namedChildren) assignment(item)
    }
  }
  function declarations(body, owner = '') {
    for (const item of body.namedChildren) {
      const node = item.type === 'decorated_definition' ? item.childForFieldName('definition') : item
      if (!node) continue
      const name = node.childForFieldName('name')?.text
      if (node.type === 'function_definition') add(name, owner ? 'method' : 'function', node, owner)
      if (node.type === 'class_definition') {
        add(name, 'class', node, owner)
        const block = node.childForFieldName('body')
        if (block && name) declarations(block, owner ? owner + '.' + name : name)
      }
      if (!owner && node.type === 'expression_statement') {
        let expr = node.firstNamedChild
        while (expr?.type === 'assignment') {
          assignment(expr.childForFieldName('left'))
          expr = expr.childForFieldName('right')
        }
      }
    }
  }
  declarations(root)
  return { imports, symbols, details: { bindings } }
}

export function pythonResolver(files, configs) {
  const byPath = new Map(files.map(f => [f.path, f.details.bindings]))
  const directories = new Set()
  for (const file of files) {
    for (let dir = path.dirname(file.path); dir !== '.' && !directories.has(dir); dir = path.dirname(dir)) {
      directories.add(dir)
    }
  }
  function initializer(dir) {
    return ['__init__.py', '__init__.pyi'].map(f => path.join(dir, f)).find(f => byPath.has(f))
  }
  function moduleAt(stem) {
    return initializer(stem) || [stem + '.py', stem + '.pyi'].find(f => byPath.has(f))
  }
  const roots = new Map()
  function searchRoots(dir) {
    if (roots.has(dir)) return roots.get(dir)
    const result = new Set()
    let parent = dir
    while (parent !== '.' && initializer(parent)) parent = path.dirname(parent)
    if (parent !== dir) result.add(parent)
    for (let folder = dir; ; folder = path.dirname(folder)) {
      if (configs.has(path.join(folder, 'pyproject.toml')) || folder === '.') {
        result.add(folder)
        result.add(path.join(folder, 'src'))
      }
      if (path.basename(folder) === 'src') result.add(folder)
      if (folder === '.') break
    }
    roots.set(dir, result)
    return result
  }
  function locate(file, ref) {
    const dir = path.dirname(file.path)
    const dots = ref.specifier.match(/^\.+/)?.[0].length ?? 0
    const parts = ref.specifier.slice(dots).split('.').filter(Boolean)
    const missing = {
      missing: 'unresolved',
      specifier: !parts.length && ref.member ? ref.specifier + ref.member : ref.specifier,
    }
    let stem
    if (dots) {
      const depth = (dir === '.' ? 0 : dir.split('/').length) + Number(Boolean(initializer('.')))
      if (depth < dots) return missing
      stem = path.join(dir, '../'.repeat(dots - 1), ...parts)
    } else {
      for (const root of searchRoots(dir)) {
        const top = path.join(root, parts[0])
        if (moduleAt(top) || directories.has(top)) {
          stem = path.join(root, ...parts)
          break
        }
      }
      if (stem === undefined) return { missing: 'external' }
    }
    const base = parts.length ? moduleAt(stem) : initializer(stem)
    if (ref.member && directories.has(stem)) {
      const child = moduleAt(path.join(stem, ref.member))
      // An initializer can explicitly expose a name that shadows a module.
      // Its own relative import, however, must resolve to the child file.
      if (child && (file.path === base || !byPath.get(base)?.has(ref.member))) return { target: child }
      if (!parts.length && (!byPath.get(base)?.has(ref.member) || file.path === base)) return missing
    }
    if (!base) return missing
    return { target: base }
  }
  return locate
}
