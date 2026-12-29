import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { serve } from '../src/server.mjs'

const modulePath = 'src/测试 工具.ts'
const original = 'export const original = 1;\n'
const changed = 'export const updated = 2;\n'
const sourceUrl = (path) => '/api/source?path=' + encodeURIComponent(path)

// Using node:http lets the tests set Host and Sec-Fetch-Site without a
// browser or fetch implementation rewriting them.
function http(url, path, headers = {}, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = request(
      url + path,
      {
        method,
        headers,
        signal: AbortSignal.timeout(5000),
      },
      (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => {
          body += chunk
        })
        res.on('error', reject)
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }))
      }
    )
    req.on('error', reject)
    req.end()
  })
}

async function fixture(t, watch) {
  const temp = await mkdtemp(join(tmpdir(), 'lattice-http-'))
  const root = join(temp, 'project')
  let app
  t.after(async () => {
    try {
      await app?.close()
    } finally {
      await rm(temp, { recursive: true, force: true, maxRetries: 3 })
    }
  })
  await mkdir(join(root, 'src'), { recursive: true })
  await mkdir(join(temp, 'sibling'))
  await Promise.all([
    writeFile(join(root, '.gitignore'), 'src/local.ts\n'),
    writeFile(join(root, 'entry.ts'), 'import "./src/测试 工具";\n'),
    writeFile(join(root, modulePath), original),
    writeFile(join(root, 'src/local.ts'), 'const ignored = true;'),
    writeFile(join(temp, 'sibling/测试 工具.ts'), 'const outside = true;'),
  ])
  app = await serve(root, 0, watch)
  const { url } = app
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/)
  const page = await http(url, '/')
  assert.equal(page.status, 200)
  assert.equal(page.headers['cache-control'], 'no-store')
  const token = page.body.match(/<meta name="session" content="([^"]+)"\s*\/?>/)?.[1]
  assert.ok(token && token !== '__SESSION__')
  const api = (path, headers, method) =>
    http(url, path, { 'x-lattice-session': token, ...headers }, method)
  async function json(path, method) {
    const res = await api(path, {}, method)
    assert.equal(res.status, 200, path + ' ' + res.status)
    assert.match(res.headers['content-type'], /^application\/json/)
    return JSON.parse(res.body)
  }
  // Poll the HTTP API for the intended state, not an exact event count. A
  // single editor save can legitimately cause several filesystem events.
  async function snapshot(after = 0, matches = () => true) {
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline) {
      const status = await json('/api/status')
      assert.equal(status.project, 'project')
      assert.equal(status.error, undefined)
      assert.equal(status.watchError, undefined)
      assert.equal(status.watching, watch)
      if (!status.running && status.revision > after) {
        const data = await json('/api/snapshot')
        if (matches(data)) return data
      }
      await delay(60)
    }
    assert.fail('Timed out waiting for matching snapshot after revision ' + after)
  }
  return { temp, root, url, api, json, snapshot }
}

test('HTTP API checks session, host, origin, request site and method', async (t) => {
  const { url, api, snapshot } = await fixture(t, true)
  const first = await snapshot()
  assert.equal(first.project, 'project')
  assert.deepEqual(
    first.files.map((f) => f.path),
    ['entry.ts', modulePath]
  )
  assert.deepEqual(first.edges, [{ from: 'entry.ts', to: modulePath, line: 1, kind: 'import' }])
  for (const path of ['/api/status', '/api/snapshot', sourceUrl(modulePath)]) {
    assert.equal((await http(url, path)).status, 403)
    assert.equal((await api(path, { 'x-lattice-session': 'invalid' })).status, 403)
  }
  assert.equal((await http(url, '/api/refresh', {}, 'POST')).status, 403)
  for (const headers of [
    { host: 'other.invalid' },
    { origin: 'https://other.invalid' },
    { 'sec-fetch-site': 'cross-site' },
    { 'sec-fetch-site': 'same-site' },
  ]) {
    assert.equal((await http(url, '/', headers)).status, 403)
    assert.equal((await api('/api/status', headers)).status, 403)
  }
  assert.equal((await api('/api/status', { origin: url, 'sec-fetch-site': 'same-origin' })).status, 200)
  assert.equal((await api('/api/status', {}, 'POST')).status, 405)
  assert.ok([404, 405].includes((await api('/api/refresh')).status))
})

test('source requires an indexed path which still resolves to the intended project file', async (t) => {
  const { root, temp, api, json, snapshot } = await fixture(t, false)
  await snapshot()
  assert.deepEqual(await json(sourceUrl(modulePath)), { code: original })
  for (const path of [
    'src/local.ts',
    '.gitignore',
    '../sibling/测试 工具.ts',
    join(temp, 'sibling/测试 工具.ts'),
    'src/../entry.ts',
    'missing.ts',
  ]) {
    assert.equal((await api(sourceUrl(path))).status, 404, path)
  }
  await writeFile(join(root, 'entry.ts'), Buffer.alloc(2 * 1024 * 1024 + 1))
  assert.equal((await api(sourceUrl('entry.ts'))).status, 404)
  // Simulate a stale snapshot after an indexed directory is replaced.
  await rename(join(root, 'src'), join(root, 'saved'))
  await symlink(
    join(temp, 'sibling'),
    join(root, 'src'),
    process.platform === 'win32' ? 'junction' : 'dir'
  )
  assert.equal((await api(sourceUrl(modulePath))).status, 404)
})

test('watch mode republishes changed declarations and removes deleted dependency edges', async (t) => {
  const { root, snapshot, api } = await fixture(t, true)
  const before = await snapshot()
  const file = (data) => data.files.find((f) => f.path === modulePath)
  await writeFile(join(root, modulePath), changed)
  const edited = await snapshot(before.revision, (data) => file(data)?.symbols[0]?.name === 'updated')
  assert.notEqual(file(edited).hash, file(before).hash)
  await rm(join(root, modulePath))
  const deleted = await snapshot(edited.revision, (data) => !file(data))
  assert.deepEqual(deleted.edges, [])
  assert.deepEqual(deleted.files[0].unresolved, ['./src/测试 工具'])
  assert.equal((await api(sourceUrl(modulePath))).status, 404)
})

test('manual mode keeps the snapshot until POST refresh', async (t) => {
  const { root, snapshot, json } = await fixture(t, false)
  const before = await snapshot()
  await writeFile(join(root, 'new.ts'), 'export const added = true;')
  await delay(800) // longer than the watch debounce
  assert.deepEqual(await json('/api/snapshot'), before)
  const refreshing = await json('/api/refresh', 'POST')
  assert.equal(refreshing.running, true)
  assert.equal(refreshing.watching, false)
  const after = await snapshot(before.revision)
  assert.ok(after.files.some((f) => f.path === 'new.ts'))
})
