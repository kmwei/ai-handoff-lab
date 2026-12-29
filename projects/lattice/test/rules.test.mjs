import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { analyze } from '../src/analysis.mjs'
import { checkRules, parseRules } from '../src/rules.mjs'

const boundary = { name: '浏览器禁止引用服务端', from: 'web/', to: 'server/' }
const config = (...rules) => JSON.stringify({ deny: rules })

function inspect(links, ...rules) {
  const edges = links.map(([from, to, line = 1, kind = 'import']) => ({ from, to, line, kind }))
  const paths = new Set(edges.flatMap((edge) => [edge.from, edge.to]))
  const snapshot = { files: [...paths].map((path) => ({ path })), edges }
  return checkRules(snapshot, analyze(snapshot), parseRules(config(...rules)))
}

test('validates strict JSON configuration, rejecting typos and ambiguous boundaries', () => {
  const [parsed] = parseRules('\uFEFF' + config(boundary))
  assert.equal(parsed.transitive, false)
  assert.deepEqual(parsed.except, new Set())
  for (const input of [
    '{',
    'null',
    '[]',
    '{}',
    config(),
    config(boundary, boundary),
    '{"deny":[null]}',
    '{"deny":[{}]}',
    '{"__proto__":{},"deny":[]}',
    ...[
      { name: ' ' },
      { from: '../web/' },
      { to: 'server/*.js' },
      { from: '' },
      { from: 'web//' },
      { from: './web' },
      { from: '/web/' },
      { to: 'C:\\test' },
      { transitive: 'false' },
      { transitve: true },
      { except: 'a' },
      { except: ['server/'] },
      { except: ['server2/file.js'] },
      { to: 'server/x.js', except: ['server/x.js'] },
    ].map((change) => config({ ...boundary, ...change })),
  ])
    assert.throws(() => parseRules(input), /规则|deny/)
})

test('folder prefixes are segment-safe, exact files stay exact and repeated imports deduplicate', () => {
  const links = [
    ['web/index.ts', 'server/db.ts', 8],
    ['web/index.ts', 'server/db.ts', 3, 'type'],
    ['web/index.ts', 'server/public.ts'],
    ['web/index.ts', 'server/nested/private.ts'],
    ['web/index.ts', 'server2/db.ts'],
    ['website/index.ts', 'server/db.ts'],
    ['web/index.tsx', 'server/db.tsx'],
  ]
  const { violations, ruleWarnings } = inspect(
    links,
    { ...boundary, except: ['server/public.ts'] },
    { name: '精确文件', from: 'web/index.ts', to: 'server/db.ts' }
  )
  assert.deepEqual(ruleWarnings, [])
  assert.deepEqual(
    violations.map((v) => v.to),
    ['server/db.ts', 'server/nested/private.ts', 'server/db.tsx', 'server/db.ts']
  )
  assert.deepEqual(violations[0].steps, [
    { from: 'web/index.ts', to: 'server/db.ts', line: 3, kind: 'type' },
  ])
})

test('transitive check walks through allowed modules, selects the shortest path and terminates on cycles', () => {
  const links = [
    ['web/index.ts', 'other/a.ts'],
    ['other/a.ts', 'other/b.ts'],
    ['other/b.ts', 'server/db.ts'],
    ['other/b.ts', 'other/a.ts'],
    ['web/index.ts', 'server/public.ts', 13, 'dynamic'],
    ['server/public.ts', 'server/private.ts', 6, 'export'],
  ]
  const rule = { ...boundary, except: ['server/public.ts'] }
  assert.deepEqual(inspect(links, rule).violations, [])
  const { violations } = inspect(links, { ...rule, transitive: true })
  assert.deepEqual(violations, [
    {
      rule: rule.name,
      from: 'web/index.ts',
      to: 'server/private.ts',
      distance: 2,
      omittedSteps: 0,
      steps: [
        { from: 'web/index.ts', to: 'server/public.ts', line: 13, kind: 'dynamic' },
        { from: 'server/public.ts', to: 'server/private.ts', line: 6, kind: 'export' },
      ],
    },
  ])
})

test('overlapping selectors require an actual dependency and unmatched patterns are visible', () => {
  const links = [
    ['web/a.js', 'shared.js'],
    ['shared.js', 'web/b.js'],
    ['web/b.js', 'ok.js'],
  ]
  const { violations, ruleWarnings } = inspect(
    links,
    { ...boundary, to: 'web/', transitive: true },
    { name: '空匹配', from: 'missing/', to: 'other/' }
  )
  assert.equal(violations.length, 1)
  assert.equal(violations[0].from, 'web/a.js')
  assert.equal(violations[0].to, 'web/b.js')
  assert.equal(ruleWarnings.length, 2)
})

test('large chain uses bounded evidence per source and preserves the final crossing', () => {
  const links = Array.from({ length: 9999 }, (_, i) => ['web/' + i, 'web/' + (i + 1)])
  links.push(['web/9999', 'server/end.js', 28])
  const { violations } = inspect(links, { ...boundary, transitive: true })
  assert.equal(violations.length, 10000)
  assert.equal(violations[0].distance, 10000)
  assert.equal(violations[0].steps.length, 12)
  assert.equal(violations[0].omittedSteps, 9988)
  assert.equal(violations[0].steps.at(-1).line, 28)
})

test('CLI rules are explicit, preserve JSON and Markdown, and distinguish config errors from violations', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'lattice-rules-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
  const run = (...args) =>
    spawnSync(process.execPath, [cli, 'project', ...args], {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
    })
  await mkdir(join(cwd, 'project/web'), { recursive: true })
  await mkdir(join(cwd, 'project/server'))
  await writeFile(join(cwd, 'project/web/app.js'), "\nimport '../server/api.js'")
  await writeFile(join(cwd, 'project/server/api.js'), "export * from './db.js'")
  await writeFile(join(cwd, 'project/server/db.js'), 'export const db = 42')
  const path = join(cwd, 'lattice.rules.json')
  const args = ['--rules', './lattice.rules.json']
  const rule = { ...boundary, except: ['server/api.js'] }
  await writeFile(path, config({ ...rule, transitive: true }))
  const plain = run('--json')
  assert.equal(plain.status, 0, plain.stderr)
  assert.equal('violations' in JSON.parse(plain.stdout), false)
  const result = run(...args, '--json')
  assert.equal(result.status, 1, result.stderr)
  const json = JSON.parse(result.stdout)
  assert.equal(json.summary.ruleCount, 1)
  assert.equal(json.summary.violationCount, 1)
  assert.equal(json.violations[0].steps[0].line, 2)
  assert.equal(json.violations[0].steps[1].kind, 'export')
  const text = run(...args)
  assert.equal(text.status, 1)
  assert.match(text.stdout, /web\/app.js:2.*server\/api.js/)
  assert.match(text.stdout, /server\/api.js:1.*server\/db.js/)
  const context = run(...args, '--context', 'web/app.js')
  assert.equal(context.status, 1)
  assert.match(context.stderr, /1 项违规/)
  assert.doesNotMatch(context.stdout, /架构检查/)
  await writeFile(path, config(rule))
  const ok = run(...args)
  assert.equal(ok.status, 0, ok.stderr)
  assert.match(ok.stdout, /0 项违规/)
  await writeFile(path, 'invalid')
  const error = run(...args, '--json')
  assert.equal(error.status, 2)
  assert.equal(error.stdout, '')
  assert.match(error.stderr, /JSON/)
  assert.equal(run('--rules').status, 2)
  assert.equal(run(...args, ...args).status, 2)
})
