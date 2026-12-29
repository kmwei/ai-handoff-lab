import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { parsePython, pythonResolver } from './python.mjs'
import { parseGo, goResolver } from './go.mjs'
import { parseRust, rustResolver } from './rust.mjs'

const parsers = new Map()
const extensions = new Map([
  ['js', 'JavaScript'], ['cjs', 'JavaScript'], ['mjs', 'JavaScript'], ['jsx', 'JavaScript'],
  ['ts', 'TypeScript'], ['cts', 'TypeScript'], ['mts', 'TypeScript'], ['tsx', 'TypeScript'],
  ['py', 'Python'], ['pyi', 'Python'], ['go', 'Go'], ['rs', 'Rust'],
])
const plugins = new Map([
  ['Python', { parse: parsePython, resolver: pythonResolver }],
  ['Go', { parse: parseGo, resolver: goResolver }],
  ['Rust', { parse: parseRust, resolver: rustResolver }],
])

export function languageOf(file) {
  const dot = file.lastIndexOf('.')
  return dot < 0 ? undefined : extensions.get(file.slice(dot + 1).toLowerCase())
}

// Load only the grammars actually used in the project. Resolution is anchored
// to this application, never to a node_modules directory in the scanned tree.
const require = createRequire(import.meta.url)
let initialized
async function load(language) {
  const { Parser, Language } = await import('web-tree-sitter')
  initialized ??= Parser.init()
  await initialized
  const name = 'tree-sitter-wasms/out/tree-sitter-' + language.toLowerCase() + '.wasm'
  const grammar = await Language.load(await readFile(require.resolve(name)))
  return new Parser().setLanguage(grammar)
}

function firstError(root) {
  if (!root.hasError) return
  let node = root
  while (!node.isError && !node.isMissing) {
    const child = node.children.find(c => c.hasError || c.isMissing)
    if (!child) break
    node = child
  }
  return node.startPosition.row + 1
}

export async function parseExtra(language, text) {
  if (!parsers.has(language)) parsers.set(language, load(language))
  const parser = await parsers.get(language)
  const tree = parser.parse(text)
  if (!tree) throw new Error('解析失败')
  try {
    const { rootNode } = tree
    const lines = text ? rootNode.endPosition.row + Number(!text.endsWith('\n')) : 0
    return { lines, errorLine: firstError(rootNode), ...plugins.get(language).parse(rootNode) }
  } finally {
    // Cached summaries retain plain values only. Never retain a WASM tree or
    // one of its nodes after extracting import locations and declarations.
    tree.delete()
  }
}

export function extraResolvers(files, configs, warnings) {
  const resolvers = new Map()
  for (const [language, plugin] of plugins) {
    const subset = files.filter(f => f.language === language)
    if (!subset.length) continue
    const resolve = plugin.resolver(subset, configs, warnings)
    let previous, group, line
    const used = new Set()
    // One source position per target within a grouped import. Keep separate
    // statements and per-line locations useful for source navigation.
    resolvers.set(language, (file, ref) => {
      const result = resolve(file, ref)
      if (ref.group === undefined || !result.target) return result
      if (file !== previous || ref.group !== group || ref.line !== line) {
        used.clear()
        previous = file
        group = ref.group
        line = ref.line
      }
      if (used.has(result.target)) return { targets: [] }
      used.add(result.target)
      return result
    })
  }
  return resolvers
}
