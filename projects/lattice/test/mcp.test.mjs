import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const entry = fileURLToPath(new URL('../src/mcp.mjs', import.meta.url))
const target = 'src/工具.ts'

async function connect(t) {
  const temp = await mkdtemp(join(tmpdir(), 'lattice-mcp-'))
  const root = join(temp, '小项目 test')
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [entry, root],
    cwd: temp,
  })
  const client = new Client({ name: 'lattice-test', version: '1.0.0' })
  t.after(async () => {
    try {
      await client.close()
    } finally {
      await rm(temp, { recursive: true, force: true, maxRetries: 3 })
    }
  })
  await mkdir(join(root, 'src'), { recursive: true })
  await Promise.all([
    writeFile(join(temp, 'outside.ts'), 'export const elsewhere = 42;'),
    writeFile(join(root, '.gitignore'), 'hidden.ts\n'),
    writeFile(join(root, 'hidden.ts'), 'export const ignored = 42;'),
    writeFile(join(root, 'main.ts'), '// entry\nimport "./src/mid";'),
    writeFile(join(root, 'src/mid.ts'), 'export { helper } from "./工具";'),
    writeFile(join(root, target), 'throw Error("SOURCE_BODY");\nexport const helper = () => 42;'),
  ])
  await client.connect(transport, { timeout: 15_000 })
  async function call(name, args = {}, error = false) {
    const response = await client.callTool({ name, arguments: args }, undefined, { timeout: 15_000 })
    const [content] = response.content
    assert.equal(content.type, 'text')
    assert.equal(Boolean(response.isError), error, content.text)
    assert.ok(content.text.length <= 16_000)
    assert.ok(!content.text.includes('SOURCE_BODY'))
    return error || name === 'lattice_context' ? content.text : JSON.parse(content.text)
  }
  return { client, call, root, temp }
}

test('MCP stdio exposes five read-only indexed queries using a real client', async (t) => {
  const { client, call } = await connect(t)
  const { tools } = await client.listTools()
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [
    'lattice_context',
    'lattice_impact',
    'lattice_overview',
    'lattice_route',
    'lattice_search',
  ])
  for (const tool of tools) {
    assert.equal(tool.annotations.readOnlyHint, true)
    assert.equal(tool.annotations.openWorldHint, false)
    assert.equal(tool.inputSchema.additionalProperties, false)
  }
  const overview = await call('lattice_overview', { limit: 1 })
  assert.equal(overview.fileCount, 3)
  assert.equal(overview.linkCount, 2)
  assert.equal(overview.nextOffset, 1)
  assert.equal(overview.items.length, 1)
  const tail = await call('lattice_overview', { offset: overview.nextOffset })
  assert.equal(tail.items.length, 2)
  assert.equal(tail.nextOffset, null)
  const [search, route, impact, report] = await Promise.all([
    call('lattice_search', { query: 'HELPER' }),
    call('lattice_route', { from: 'main.ts', to: target }),
    call('lattice_impact', { path: target }),
    call('lattice_context', { path: target, budget: 320 }),
  ])
  assert.ok(
    search.items.some((s) => s.path === target && s.line === 2 && s.name === 'helper' && s.exported)
  )
  assert.deepEqual(route.items, [
    { from: 'main.ts', to: 'src/mid.ts', line: 2, kind: 'import' },
    { from: 'src/mid.ts', to: target, line: 1, kind: 'export' },
  ])
  assert.equal(route.distance, 2)
  assert.equal(route.reachable, true)
  assert.deepEqual(impact.items, [
    { path: 'src/mid.ts', distance: 1, via: target },
    { path: 'main.ts', distance: 2, via: 'src/mid.ts' },
  ])
  assert.match(report, /^# 变更上下文/)
  assert.ok(report.includes(target))
  assert.ok(report.length <= 320)
  const reverse = await call('lattice_route', { from: target, to: 'main.ts' })
  assert.equal(reverse.reachable, false)
  assert.equal(reverse.distance, null)
  const self = await call('lattice_route', { from: target, to: target })
  assert.equal(self.reachable, true)
  assert.equal(self.distance, 0)
  assert.deepEqual(self.items, [])
})

test('MCP sees file changes, paginates long symbol results and rejects unindexed paths', async (t) => {
  const { call, root, temp } = await connect(t)
  for (const path of ['hidden.ts', '../outside.ts', join(temp, 'outside.ts'), 'src/missing.ts']) {
    assert.match(await call('lattice_impact', { path }, true), /NOT_INDEXED/)
  }
  assert.match(await call('lattice_route', { from: target, to: 'hidden.ts' }, true), /NOT_INDEXED · to/)
  for (const [name, args] of [
    ['lattice_overview', { root: temp }],
    ['lattice_search', { query: '  ' }],
    ['lattice_search', { query: 'x', limit: 101 }],
    ['lattice_context', { path: target, budget: 16_001 }],
    ['lattice_impact', { path: target, offset: -1 }],
  ]) {
    assert.match(await call(name, args, true), /Invalid arguments/)
  }
  const many = Array.from(
    { length: 120 },
    (_, i) => 'export const longsymbol' + i + 'a'.repeat(290) + '=1;'
  )
  await writeFile(join(root, target), many.join('\n'))
  const request = { query: 'longsymbol', limit: 100 }
  const first = await call('lattice_search', request)
  assert.equal(first.total, 120)
  assert.ok(first.items.length > 0 && first.items.length < 100)
  assert.equal(first.nextOffset, first.items.length)
  const second = await call('lattice_search', { ...request, offset: first.nextOffset })
  assert.equal(second.items[0].line, first.nextOffset + 1)
  await rm(join(root, target))
  const after = await call('lattice_overview')
  assert.equal(after.fileCount, 2)
  assert.equal(after.unresolvedCount, 1)
  assert.match(await call('lattice_context', { path: target }, true), /NOT_INDEXED/)
  await rename(root, join(temp, 'old'))
  await mkdir(root)
  assert.match(await call('lattice_overview', {}, true), /INDEX_UNAVAILABLE/)
})

test('missing project argument exits with a usage error and empty protocol stream', () => {
  const run = spawnSync(process.execPath, [entry], { encoding: 'utf8', timeout: 15_000 })
  assert.equal(run.status, 2)
  assert.equal(run.stdout, '')
  assert.match(run.stderr, /用法/)
})
