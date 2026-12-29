import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { indexProject } from '../src/indexer.mjs'

async function fixture(t, sources) {
  const root = await mkdtemp(path.join(tmpdir(), 'lattice-index-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const [name, text] of Object.entries(sources)) {
    const file = path.join(root, name)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, text)
  }
  return root
}

test('extracts declarations, explicit imports, dynamic imports and type references from syntax', async (t) => {
  const code = [
    '// require("./not-real")',
    'import { a } from "./lib.js";',
    'export * from "./lib";',
    'import type { Query } from "./models";',
    'import { type Data } from "./models";',
    'export type { Query as Model } from "./models";',
    'type A = import("./models").Data;',
    'const b = require("./lib");',
    'export const render = async () => <div>{(await import("./lib")).a}</div>;',
    'const other = import("dynamic/" + a);',
    'const str = "import(fake)";',
    'new Worker(new URL("./worker.mjs", import.meta.url));',
    'const api = await import("node:fs/promises");',
    'require("widget"); require("widget");',
    'import "./absent"; import "./absent";',
  ].join('\r\n')
  const root = await fixture(t, {
    'app.tsx': code,
    'lib.ts': 'export const a = 1;',
    'models/index.ts': 'export interface Query {} export type Data = boolean;',
    'worker.mjs': 'throw new Error("should never run");',
  })
  const { files, edges, warnings } = await indexProject(root)
  assert.deepEqual(warnings, [])
  assert.deepEqual(
    files.map((f) => f.path),
    ['app.tsx', 'lib.ts', 'models/index.ts', 'worker.mjs']
  )
  const [app] = files
  assert.equal(app.size, Buffer.byteLength(code))
  assert.equal(app.lines, 15)
  assert.deepEqual(app.external, ['node:fs/promises', 'widget'])
  assert.deepEqual(app.unresolved, ['./absent'])
  assert.deepEqual(
    app.symbols.find((s) => s.name === 'render'),
    { name: 'render', kind: 'function', line: 9, exported: true }
  )
  assert.ok(edges.every((e) => e.from === 'app.tsx'))
  assert.deepEqual(
    edges.map((e) => [e.to, e.line, e.kind]),
    [
      ['lib.ts', 2, 'import'],
      ['lib.ts', 3, 'export'],
      ['models/index.ts', 4, 'type'],
      ['models/index.ts', 5, 'type'],
      ['models/index.ts', 6, 'type'],
      ['models/index.ts', 7, 'type'],
      ['lib.ts', 8, 'require'],
      ['lib.ts', 9, 'dynamic'],
      ['worker.mjs', 12, 'dynamic'],
    ]
  )
})

test('handles Unicode names, local exports, CommonJS, and extension substitution', async (t) => {
  const root = await fixture(t, {
    '子目录/源.mts': [
      'import db = require("../db.cjs");',
      'const { id: 编号, user: { name } } = db;',
      'export { 编号, name as 用户 };',
      'export default class Service { run() {} }',
      'interface Private {}',
      'export enum Flag { On }',
      '',
    ].join('\n'),
    'db.cts': 'const name = "John"; module.exports = { name, id: 1 };',
    'main.cjs': 'exports.start = () => require("./子目录/源.mjs");',
    'empty.jsx': '',
  })
  const { files, edges, warnings } = await indexProject(root)
  assert.deepEqual(warnings, [])
  const src = files.find((f) => f.path === '子目录/源.mts')
  assert.equal(src.lines, 6)
  assert.ok(src.symbols.some((s) => s.name === '编号' && s.exported))
  assert.ok(src.symbols.some((s) => s.name === '用户' && s.exported))
  assert.ok(src.symbols.some((s) => s.name === 'Service.run' && s.kind === 'method'))
  assert.ok(src.symbols.some((s) => s.name === 'Private' && !s.exported))
  assert.ok(src.symbols.some((s) => s.name === 'Flag' && s.exported))
  assert.deepEqual(
    files[0].symbols.filter((s) => s.exported).map((s) => s.name),
    ['name', 'id']
  )
  assert.equal(files.find((f) => f.path === 'empty.jsx').lines, 0)
  assert.deepEqual(edges, [
    { from: 'main.cjs', to: '子目录/源.mts', kind: 'require', line: 1 },
    { from: '子目录/源.mts', to: 'db.cts', kind: 'require', line: 1 },
  ])
})

test('honors inherited tsconfig paths and independent nested jsconfig aliases', async (t) => {
  const root = await fixture(t, {
    'tsconfig.json': '{ "extends": "./tsconfig.base" }',
    'tsconfig.base.json': '{"compilerOptions": { "baseUrl": ".", "paths": {"@/*":["src/*"]} }}',
    'src/view.jsx': 'export const View = () => <main/>;',
    'src/main.ts': 'import "@/view"; import "@/absent"; import "src/view";',
    'nested/jsconfig.json': '{ // local settings\n"compilerOptions": { "paths": {"@/*":["./*"]}, }, }',
    'nested/entry.js': 'import "@/view";',
    'nested/view.js': '',
  })
  const { files, edges, warnings } = await indexProject(root)
  assert.deepEqual(warnings, [])
  assert.deepEqual(files.find((f) => f.path === 'src/main.ts').unresolved, ['@/absent'])
  assert.deepEqual(
    edges.map((e) => e.to),
    ['nested/view.js', 'src/view.jsx', 'src/view.jsx']
  )
})

test('retains aliases under truncation and ignores paths outside the indexed project', async (t) => {
  const root = await fixture(t, {
    'app.ts': 'import "@/data"; import "@/elsewhere"; import "../foreign";',
    'data.ts': 'export const data = 1;',
    'extra.ts': '',
    'tsconfig.json': '{"compilerOptions":{"paths":{"@/*":["./*"]}}}',
  })
  const { files, edges, warnings } = await indexProject(root, { maxFiles: 2 })
  assert.equal(warnings.length, 1)
  assert.deepEqual(files[0].unresolved, ['@/elsewhere', '../foreign'])
  assert.deepEqual(
    edges.map((e) => e.to),
    ['data.ts']
  )
})

test('applies nested gitignore rules, exclusions and symlink boundaries', async (t) => {
  const root = await fixture(t, {
    '.gitignore': '*.generated.ts\nignored/\n',
    'ignored/index.ts': '',
    'node_modules/pkg/index.js': '',
    'dist/bundle.js': '',
    '.git/hooks/example.js': '',
    'src/.gitignore': '!good.generated.ts\nskip.ts\n',
    'src/good.generated.ts': 'export const ok = 1;',
    'src/bad.generated.ts': '',
    'src/skip.ts': '',
    'src/entry.ts': 'import "./good.generated"; import "./skip"; import "../link/foreign";',
  })
  const outside = await fixture(t, { 'foreign.ts': '' })
  await symlink(outside, path.join(root, 'link'), process.platform === 'win32' ? 'junction' : 'dir')
  const { files, edges, warnings } = await indexProject(root)
  assert.deepEqual(warnings, [])
  assert.deepEqual(
    files.map((f) => f.path),
    ['src/entry.ts', 'src/good.generated.ts']
  )
  assert.deepEqual(files[0].unresolved, ['./skip', '../link/foreign'])
  assert.deepEqual(
    edges.map((e) => e.to),
    ['src/good.generated.ts']
  )
})

test('warns about limits and malformed source without failing the entire scan', async (t) => {
  const root = await fixture(t, {
    'a.ts': 'import "./b";',
    'b.ts': ' '.repeat(80),
    'c.ts': 'export const = ;',
  })
  const small = await indexProject(root, { maxFileBytes: 40 })
  assert.deepEqual(
    small.files.map((f) => f.path),
    ['a.ts', 'c.ts']
  )
  assert.deepEqual(small.edges, [])
  assert.deepEqual(small.files[0].unresolved, ['./b'])
  assert.ok(small.warnings.some((message) => message.includes('b.ts')))
  assert.ok(small.warnings.some((message) => message.includes('c.ts')))
  for (const options of [{ maxFiles: 1 }, { maxTotalBytes: 14 }]) {
    const result = await indexProject(root, options)
    assert.deepEqual(
      result.files.map((f) => f.path),
      ['a.ts']
    )
    assert.ok(result.warnings.length)
  }
})

test('stable file identifiers detect edits that preserve the line count and byte length', async (t) => {
  const root = await fixture(t, { 'local.js': 'const n = 1;' })
  const first = await indexProject(root)
  assert.deepEqual(await indexProject(root), first)
  await writeFile(path.join(root, 'local.js'), 'const n = 2;')
  const second = await indexProject(root)
  assert.notEqual(second.files[0].hash, first.files[0].hash)
})

test('cached AST summaries follow added files, modified declarations, alias changes and deletion', async (t) => {
  const root = await fixture(t, {
    'app.ts': 'import "@/feature";',
    'broken.ts': 'const x = ;',
    'tsconfig.json': '{"compilerOptions":{"paths":{"@/*":["./src/*"]}}}',
  })
  const cache = new Map()
  const scan = () => indexProject(root, { cache })
  const before = await scan()
  assert.deepEqual(before.files[0].unresolved, ['@/feature'])
  assert.deepEqual(await scan(), before)
  const original = cache.get('app.ts')
  await mkdir(path.join(root, 'src'))
  await writeFile(path.join(root, 'src/feature.ts'), 'export const value = 1;')
  assert.equal((await scan()).edges[0].to, 'src/feature.ts')
  await writeFile(path.join(root, 'tsconfig.json'), '{"compilerOptions":{"paths":{"@/*":["./*"]}}}')
  await writeFile(path.join(root, 'feature.ts'), 'export const value = 2;')
  assert.equal((await scan()).edges[0].to, 'feature.ts')
  assert.equal(cache.get('app.ts'), original)
  await rm(path.join(root, 'src/feature.ts'))
  await writeFile(path.join(root, 'broken.ts'), 'const x = 2;')
  const after = await scan()
  assert.deepEqual(after.warnings, [])
  assert.equal(cache.has('src/feature.ts'), false)
  assert.deepEqual(after, await indexProject(root))
})
