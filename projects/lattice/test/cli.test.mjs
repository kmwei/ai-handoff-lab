import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))

function run(...args) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000,
  })
  if (result.error) throw result.error
  return result
}

async function fixture(t, cyclic = false) {
  const root = await mkdtemp(join(tmpdir(), 'lattice 测试-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'src'))
  await writeFile(join(root, 'app.ts'), "import './src/a'; import './missing'")
  await writeFile(join(root, 'src', 'a.ts'), "export * from './b'")
  await writeFile(join(root, 'src', 'b.ts'), cyclic ? "import './a'" : 'export const b = 2')
  return root
}

test('help and argument errors work without indexing', () => {
  const help = run('--help')
  assert.equal(help.status, 0)
  assert.match(help.stdout, /--impact/)
  assert.match(help.stdout, /--fail-on-cycle/)
  for (const args of [['--unknown'], ['--route', 'x', '--json'], ['--impact'], ['a', 'b']]) {
    const result = run(...args)
    assert.equal(result.status, 2)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, /--help/)
  }
})

test('reports normalized paths and machine-readable queries without failing on an acyclic graph', async (t) => {
  const root = await fixture(t)
  const result = run(
    '--json',
    root,
    '--impact',
    '.\\src\\b.ts',
    '--route',
    join(root, 'app.ts'),
    './src/b.ts',
    '--fail-on-cycle'
  )
  assert.equal(result.status, 0, result.stderr)
  const report = JSON.parse(result.stdout)
  assert.equal(report.summary.fileCount, 3)
  assert.equal(report.summary.linkCount, 2)
  assert.equal(report.summary.unresolvedCount, 1)
  assert.equal(report.files.length, 3)
  assert.equal(report.edges.length, 2)
  assert.deepEqual(report.cycles, [])
  assert.deepEqual(report.route, ['app.ts', 'src/a.ts', 'src/b.ts'])
  assert.deepEqual(report.impact, [
    { path: 'src/a.ts', distance: 1, via: 'src/b.ts' },
    { path: 'app.ts', distance: 2, via: 'src/a.ts' },
  ])
  assert.deepEqual(report.hubs[0], { path: 'src/a.ts', count: 1 })
})

test('cycle gate keeps the full report and returns 1 only when enabled', async (t) => {
  const root = await fixture(t, true)
  const gate = run(root, '--json', '--fail-on-cycle')
  assert.equal(gate.status, 1, gate.stderr)
  assert.deepEqual(JSON.parse(gate.stdout).cycles, [['src/a.ts', 'src/b.ts']])
  const normal = run(root, '--route', 'src/a.ts', 'app.ts', '--impact', 'src/b.ts')
  assert.equal(normal.status, 0, normal.stderr)
  assert.match(normal.stdout, /1 组循环/)
  assert.match(normal.stdout, /无可达路径/)
  assert.match(normal.stdout, /变更影响/)
  assert.match(normal.stdout, /\.\/missing/)
})

test('invalid input paths do not look like successful empty impact reports', async (t) => {
  const root = await fixture(t)
  const result = run(root, '--impact', 'foo.ts', '--json')
  assert.equal(result.status, 2)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, /foo\.ts/)
  const missing = run(join(root, 'absent'))
  assert.equal(missing.status, 2)
  assert.equal(missing.stdout, '')
})

test('context outputs bounded Markdown or a JSON field, validating CLI combinations', async (t) => {
  const root = await fixture(t)
  const args = [root, '--context', 'src/a.ts', '--budget', '400']
  const normal = run(...args)
  assert.equal(normal.status, 0, normal.stderr)
  assert.ok(normal.stdout.length <= 400)
  assert.match(normal.stdout, /^# 变更上下文/)
  assert.match(normal.stdout, /src\/a.ts/)
  const json = run(...args, '--json', '--impact', 'src/a.ts')
  assert.equal(json.status, 0, json.stderr)
  assert.equal(JSON.parse(json.stdout).context, normal.stdout)
  assert.equal(run(...args, '--impact', 'src/a.ts').status, 2)
  assert.equal(run(root, '--budget', '30').status, 2)
  assert.equal(run(root, '--context', 'app.ts', '--budget', '-2').status, 2)
})
