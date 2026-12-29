import path from 'node:path/posix'

const kinds = new Map([
  ['function_item', 'function'], ['function_signature_item', 'function'],
  ['struct_item', 'struct'], ['trait_item', 'trait'], ['enum_item', 'enum'],
  ['union_item', 'union'], ['const_item', 'constant'], ['static_item', 'variable'],
  ['type_item', 'type'], ['mod_item', 'module'], ['macro_definition', 'macro'],
])

const clean = value => value?.replace(/\s+/g, '').replace(/(^|::)r#/g, '$1')
const visible = node => node.firstNamedChild?.type === 'visibility_modifier'

// Expand grouped imports by following use-tree nodes, never by splitting
// untrusted text on commas. A renamed import still points to its original path.
function* usePaths(node, prefix = '') {
  if (!node || node.isExtra || node.hasError) return
  if (node.type === 'use_list') {
    for (const child of node.namedChildren) yield* usePaths(child, prefix)
  } else if (node.type === 'scoped_use_list') {
    const path = clean(node.childForFieldName('path')?.text)
    yield* usePaths(node.childForFieldName('list'), prefix + (path ? path + '::' : ''))
  } else if (node.type === 'use_as_clause') {
    yield* usePaths(node.childForFieldName('path'), prefix)
  } else {
    yield { specifier: prefix + clean(node.text), line: node.startPosition.row + 1 }
  }
}

export function parseRust(root) {
  const symbols = []
  const imports = []
  const inline = []
  function use(node, scope) {
    const kind = visible(node) ? 'export' : 'import'
    for (const ref of usePaths(node.childForFieldName('argument'))) {
      imports.push({ ...ref, kind, scope, group: node.startIndex })
    }
  }
  function visit(body, scope, owner, publicTrait = false) {
    let attributes = []
    for (const node of body.namedChildren) {
      if (node.isExtra) continue
      if (node.type === 'attribute_item') {
        attributes.push(node.firstNamedChild)
        continue
      }
      const attrs = attributes
      attributes = []
      const name = clean(node.childForFieldName('name')?.text)
      const kind = kinds.get(node.type)
      const line = node.startPosition.row + 1
      const nested = node.childForFieldName('body')
      if (kind && name) {
        const symbol = {
          name: [...scope, owner, name].filter(Boolean).join('::'),
          kind: owner && kind === 'function' ? 'method' : kind,
          line, exported: visible(node) || publicTrait,
        }
        if (kind === 'function' && attrs.some(a => /^(?:tokio::)?test$/.test(clean(a?.firstNamedChild?.text)))) {
          symbol.test = true
        }
        symbols.push(symbol)
      }
      if (node.type === 'mod_item' && name) {
        if (nested) {
          const child = [...scope, name]
          inline.push(child)
          visit(nested, child)
        } else {
          const attr = attrs.find(a => a?.firstNamedChild?.text === 'path')
          const value = attr?.childForFieldName('value')?.text
          const custom = attr ? value?.match(/^"([^"\\]+)"$/)?.[1] ?? '' : undefined
          imports.push({ mod: true, scope, specifier: name, kind: 'import', line, custom })
        }
      } else if (node.type === 'use_declaration') use(node, scope)
      else if (node.type === 'impl_item' && nested) {
        const type = node.childForFieldName('type')
        visit(nested, scope, clean(type?.childForFieldName('type')?.text ?? type?.text))
      } else if (node.type === 'trait_item' && nested) visit(nested, scope, name, visible(node))
      else if (node.type === 'function_item' && nested) {
        for (const local of nested.descendantsOfType('use_declaration')) use(local, scope)
      }
    }
  }
  visit(root, [])
  return { imports, symbols, details: { inline } }
}

// Only literal package/library fields are used. No Cargo commands, dependency
// downloads, build scripts, macros, or generated module files are evaluated.
function manifests(configs) {
  const packages = new Map()
  for (const [file, text] of configs) {
    if (path.basename(file) !== 'Cargo.toml') continue
    let section = ''
    const fields = new Map()
    for (const line of text.split(/\r?\n/)) {
      if (/^\s*\[/.test(line)) section = line.trim().match(/^\[(package|lib)\]/)?.[1]
      const match = section && line.match(/^\s*(name|path)\s*=\s*["']([^"']+)["']\s*(?:#.*)?$/)
      if (match) fields.set(section + '.' + match[1], match[2])
    }
    const dir = path.dirname(file)
    const name = fields.get('lib.name') ?? fields.get('package.name')
    const lib = path.join(dir, fields.get('lib.path') ?? 'src/lib.rs')
    packages.set(dir, { name: name?.replaceAll('-', '_'), lib })
  }
  return packages
}

function owner(crate, file) {
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    if (crate.has(dir)) return crate.get(dir)
    if (dir === '.') return
  }
}

function childFiles(file, ref, pkg) {
  const dir = path.dirname(file)
  const stem = path.basename(file, '.rs')
  const entry = ['lib', 'main', 'mod'].includes(stem) || file === pkg?.lib ||
    /(?:^|\/)(?:src\/bin|tests|examples|benches)$/.test(dir)
  const base = path.join(dir, ...(entry ? [] : [stem]), ...ref.scope)
  if (ref.custom !== undefined) {
    if (!ref.custom || path.isAbsolute(ref.custom)) return []
    return [path.join(ref.scope.length ? base : dir, ref.custom)]
  }
  return [path.join(base, ref.specifier + '.rs'), path.join(base, ref.specifier, 'mod.rs')]
}

function scope(file, parent) {
  return { file, parent, children: new Map(), names: new Set() }
}

function nested(node, names) {
  for (const name of names) node = node.children.get(name)
  return node
}

function rootOf(node) {
  const seen = new Set()
  while (node?.parent && !seen.has(node)) {
    seen.add(node)
    node = node.parent
  }
  return node && !seen.has(node) && !node.ambiguous ? node : undefined
}

export function rustResolver(files, configs, warnings) {
  const crates = manifests(configs)
  const roots = new Map(files.map(f => [f.path, scope(f.path)]))
  const modules = new Map()
  // Establish the module tree before resolving use statements, regardless
  // of traversal order. Inline scopes retain the same source file.
  for (const file of files) {
    const root = roots.get(file.path)
    for (const names of file.details.inline) {
      const parent = nested(root, names.slice(0, -1))
      parent.children.set(names.at(-1), scope(file.path, parent))
    }
    for (const symbol of file.symbols) {
      let node = root
      for (const part of symbol.name.split('::')) {
        node.names.add(part)
        if (!node.children.has(part)) break
        node = node.children.get(part)
      }
    }
    const pkg = owner(crates, file.path)
    for (const ref of file.imports) {
      if (!ref.mod) continue
      const parent = nested(root, ref.scope)
      const matches = childFiles(file.path, ref, pkg).filter(f => f !== file.path && roots.has(f))
      const child = matches.length === 1 && roots.get(matches[0])
      if (matches.length > 1) warnings.push(file.path + ' 模块存在多个候选文件 ' + ref.specifier)
      if (child) {
        modules.set(ref, child.file)
        if (child.parent && child.parent !== parent) child.ambiguous = true
        else child.parent = parent
      }
      if (!parent.children.has(ref.specifier)) parent.children.set(ref.specifier, child || undefined)
    }
  }
  const unresolved = { missing: 'unresolved' }
  return (file, ref) => {
    if (ref.mod) return modules.has(ref) ? { target: modules.get(ref) } : unresolved
    const current = nested(roots.get(file.path), ref.scope)
    const parts = ref.specifier.split('::').filter(Boolean)
    const first = parts[0]
    const pkg = owner(crates, file.path)
    let node = current
    let anchored = true
    if (first === 'crate') {
      parts.shift()
      node = rootOf(current)
    } else if (first === 'self') parts.shift()
    else if (first === 'super') {
      while (parts[0] === 'super') {
        parts.shift()
        if (node.ambiguous || !node.parent) return unresolved
        node = node.parent
      }
    } else if (first === pkg?.name && roots.has(pkg.lib)) {
      parts.shift()
      node = roots.get(pkg.lib)
    } else {
      anchored = false
      if (!node.children.has(first)) node = rootOf(current)
    }
    if (!node) return unresolved
    let descended = false
    for (const part of parts) {
      if (part === 'self' || part === '*') break
      if (!node.children.has(part)) {
        if (!descended && !node.names.has(part)) return anchored ? unresolved : { missing: 'external' }
        break
      }
      node = node.children.get(part)
      if (!node) return unresolved
      descended = true
    }
    return node.file === file.path ? { targets: [] } : { target: node.file }
  }
}
