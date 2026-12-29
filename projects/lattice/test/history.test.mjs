import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { deflateSync } from 'node:zlib'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import git from 'isomorphic-git'
import { indexProject } from '../src/indexer.mjs'
import { historyReport, headSnapshot } from '../src/history.mjs'

async function temporary(t) {
  const root = await realpath(tmpdir())
  const dir = await mkdtemp(join(root, 'lattice-history-'))
  t.after(async () => {
    assert.equal(dirname(await realpath(dir)), root)
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  return dir
}

async function repo(t) {
  const dir = await temporary(t)
  const options = { fs, dir }
  await git.init({ ...options, defaultBranch: 'main' })
  let count = 0
  async function commit(files, message) {
    for (const [filepath, data] of Object.entries(files)) {
      await mkdir(dirname(join(dir, filepath)), { recursive: true })
      await writeFile(join(dir, filepath), data)
      await git.add({ ...options, filepath })
    }
    const author = { name: 'Test Author', email: 'private@example.invalid', timestamp: 1_700_000_000 + count++, timezoneOffset: 0 }
    return git.commit({ ...options, message, author, committer: author })
  }
  return { dir, options, commit }
}

test('plain folders, pointers, unborn branches and unsafe refs are unavailable without throwing', async t => {
  const dir = await temporary(t)
  const empty = { files: [] }
  assert.equal((await historyReport(dir,empty)).available,false)
  assert.equal((await headSnapshot(dir)).snapshot,null)
  const gitdir = join(dir, '.git')
  await writeFile(gitdir, 'gitdir: ../elsewhere')
  assert.match((await historyReport(dir,empty)).reason,/真实/)
  await unlink(gitdir)
  await git.init({ fs, dir, defaultBranch: 'main' })
  assert.match((await historyReport(dir,empty)).reason,/尚无/)
  await writeFile(join(gitdir,'HEAD'), 'ref: refs/heads/../../../bad')
  assert.match((await historyReport(dir,empty)).reason,/分支引用/)
})

test('first-parent activity, Unicode paths, byte-level workspace changes, limits, and private metadata', async t => {
  const { dir, commit } = await repo(t)
  const path = '模块 空格/时间#(1).ts'
  const first = await commit({
    'app.ts': 'export const start = 1', [path]: 'export const t = 2', 'delete.js': 'void 0',
    'hidden.ts': 'export const x = 2', 'readme.md': '# first',
  }, '初始化')
  await commit({
    'app.ts': 'export const start = 3', [path]: 'export const t = 4',
  }, '一起调整\n\nPRIVATE_MESSAGE_BODY')
  const head = await commit({ 'app.ts': 'export const start = 5' }, '更新 private@example.invalid')
  await writeFile(join(dir,'app.ts'), 'export const start = 6')
  await writeFile(join(dir,'new.js'), 'throw Error("PRIVATE_SOURCE")')
  await writeFile(join(dir,'.gitignore'), 'hidden.ts\n')
  await unlink(join(dir,'delete.js'))
  const snapshot = await indexProject(dir)
  const report = await historyReport(dir,snapshot)
  assert.ok(report.available, report.reason)
  assert.equal(report.branch,'main')
  assert.equal(report.head,head)
  assert.equal(report.commits.length,3)
  assert.equal(report.commits[2].id,first)
  assert.equal(report.commits[2].date, new Date(1_700_000_000_000).toISOString())
  assert.deepEqual(report.commits[1].paths,['app.ts',path])
  assert.deepEqual(report.changes,[
    { path:'app.ts',status:'modified' },
    { path:'delete.js',status:'deleted' },
    { path:'new.js',status:'added' },
  ])
  assert.deepEqual(report.hotspots[0],{path:'app.ts',commits:3,lastDate:report.commits[0].date})
  assert.deepEqual(report.pairs,[{a:'app.ts',b:path,together:2}])
  assert.doesNotMatch(JSON.stringify(report),/PRIVATE_|private@example|Test Author|hidden\.ts|readme\.md/)
  const recent = await historyReport(dir,snapshot,{limit:1})
  assert.equal(recent.commits.length,1)
  assert.deepEqual(recent.commits[0].paths,['app.ts'])
  assert.ok(recent.warnings.length)
  assert.deepEqual(recent.pairs,[])
  await writeFile(join(dir,'.git/HEAD'), head + '\n')
  assert.equal((await historyReport(dir,snapshot)).branch,'HEAD')
})

test('historical snapshots honor aliases and ignore files, leave worktree untouched, and remove temporary files', async t => {
  const {dir,commit} = await repo(t)
  const head = await commit({
    'src/app.ts': "import { value } from '@lib/data'\nexport const old = value",
    'src/lib/data.ts': 'export const value = 2',
    'tsconfig.json': JSON.stringify({compilerOptions:{baseUrl:'.',paths:{'@lib/*':['src/lib/*']}}}),
    'ignored.ts': 'throw Error("ignored")',
  }, '准备快照')
  const latest = await commit({'.gitignore':'ignored.ts\n'}, '忽略')
  assert.notEqual(head,latest)
  const expected = await indexProject(dir)
  await writeFile(join(dir,'src/app.ts'), 'export const changed = 1')
  await unlink(join(dir,'src/lib/data.ts'))
  // Isolate the temp root from snapshots being taken in other test workers.
  const privateTmp = await temporary(t)
  const key = process.platform === 'win32' ? 'TEMP' : 'TMPDIR'
  const original = process.env[key]
  process.env[key] = privateTmp
  let result
  try {
    result = await headSnapshot(dir)
  } finally {
    if (original === undefined) delete process.env[key]
    else process.env[key] = original
  }
  assert.deepEqual(result.warnings,[])
  assert.equal(result.head,latest)
  assert.deepEqual(result.snapshot,expected)
  assert.equal(result.snapshot.edges[0].to,'src/lib/data.ts')
  assert.equal(result.snapshot.files.length,2)
  assert.equal(await readFile(join(dir,'src/app.ts'),'utf8'),'export const changed = 1')
  await assert.rejects(readFile(join(dir,'src/lib/data.ts')), {code:'ENOENT'})
  assert.deepEqual(await readdir(privateTmp),[])
})

test('packed refs, v2 index and Git packfile produce the same report and snapshot as loose objects', async t => {
  const { dir, options, commit } = await repo(t)
  await commit({ 'index.js':'export const initial = 1' }, 'first')
  const head = await commit({ 'index.js':'export const final = 2', 'a.ts':'export {}' }, 'second')
  const snapshot = await indexProject(dir)
  const loose = await historyReport(dir,snapshot)
  const objects = join(dir,'.git/objects')
  const oids = []
  for (const prefix of await readdir(objects)) {
    if (!/^[0-9a-f]{2}$/.test(prefix)) continue
    for (const suffix of await readdir(join(objects,prefix))) oids.push(prefix + suffix)
  }
  const { filename } = await git.packObjects({ ...options, oids, write:true })
  await git.indexPack({ ...options, filepath:'.git/objects/pack/' + filename })
  for (const oid of oids) await unlink(join(objects,oid.slice(0,2),oid.slice(2)))
  await writeFile(join(dir,'.git/packed-refs'),head + ' refs/heads/main\n')
  await unlink(join(dir,'.git/refs/heads/main'))
  assert.deepEqual(await historyReport(dir,snapshot),loose)
  assert.deepEqual((await headSnapshot(dir)).snapshot,snapshot)
})

test('does not follow a linked Git object directory', async t => {
  const {dir,commit} = await repo(t)
  await commit({'entry.js':'export const marker=1'},'first')
  const other = await temporary(t)
  await mkdir(join(other,'.git'))
  await writeFile(join(other,'.git/HEAD'),await readFile(join(dir,'.git/refs/heads/main')))
  await symlink(join(dir,'.git/objects'),join(other,'.git/objects'),process.platform === 'win32' ? 'junction' : 'dir')
  const report = await historyReport(other,{files:[]})
  assert.equal(report.available,false)
  assert.match(report.reason,/符号链接/)
  assert.equal((await headSnapshot(other)).snapshot,null)
})

test('reads a packed blob using both offset and reference deltas', async t => {
  const {dir,options,commit} = await repo(t)
  await commit({'x.js':'void 3'},'delta')
  const oid = content => createHash('sha1').update('blob 6\0' + content).digest()
  const base = Buffer.concat([Buffer.from([0x36]),deflateSync('void 1')])
  // Both deltas copy "void " and then insert their own final digit.
  const delta = digit => deflateSync(Buffer.from([6,6,0x90,5,1,digit]))
  const pack = Buffer.concat([
    Buffer.from('PACK\0\0\0\x02\0\0\0\x03'), base,
    Buffer.from([0x66,base.length]), delta(50),
    Buffer.from([0x76]), oid('void 2'), delta(51),
  ])
  const checksum = createHash('sha1').update(pack).digest()
  const filepath = '.git/objects/pack/pack-' + checksum.toString('hex') + '.pack'
  await writeFile(join(dir,filepath),Buffer.concat([pack,checksum]))
  await git.indexPack({...options,filepath})
  const loose = oid('void 3').toString('hex')
  await unlink(join(dir,'.git/objects',loose.slice(0,2),loose.slice(2)))
  const result = await headSnapshot(dir)
  assert.deepEqual(result.warnings,[])
  assert.deepEqual(result.snapshot,await indexProject(dir))
})

test('a missing parent truncates history instead of marking every file as new', async t => {
  const {dir,commit} = await repo(t)
  const first = await commit({'a.js':'void 0'},'one')
  await commit({'b.js':'void 1'},'two')
  await unlink(join(dir,'.git/objects',first.slice(0,2),first.slice(2)))
  const report = await historyReport(dir,await indexProject(dir))
  assert.equal(report.available,true)
  assert.deepEqual(report.changes,[])
  assert.deepEqual(report.hotspots,[])
  assert.match(report.warnings[0],/历史已截断/)
})
