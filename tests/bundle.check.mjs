import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { apps } from '../shared/catalog.js'
import { server } from '../tools/serve.mjs'
for (const id of ['index', ...apps.map((a) => a.id)]) {
  test('standalone page with matching script policy and notices · ' + id, async () => {
    const body = await readFile('dist/' + id + '.html', 'utf8')
    const scripts = [...body.matchAll(/<script type="module">([\s\S]+?)<\/script>/g)]
    assert.equal(scripts.length, 1)
    const hash = createHash('sha256').update(scripts[0][1].replace(/\r\n?/g, '\n')).digest('base64')
    assert.ok(body.includes("script-src 'sha256-" + hash + "'"))
    assert.ok(body.includes("connect-src 'none'"))
    assert.ok(body.includes('MIT License') && body.includes('lucide') && body.includes('papaparse'))
    assert.doesNotMatch(
      body,
      /<(?:script|img|iframe)\s+[^>]*src=["']https?:|@import\s*["']|sourceMappingURL=/i
    )
  })
}
test('preview server serves only the built pages over loopback', async (t) => {
  const service = server().listen(0, '127.0.0.1')
  t.after(() => service.close())
  await once(service, 'listening')
  const url = 'http://127.0.0.1:' + service.address().port
  const res = await fetch(url + '/')
  assert.equal(res.status, 200)
  assert.equal(await res.text(), await readFile('dist/index.html', 'utf8'))
  for (const path of [
    '/LICENSE',
    '/package.json',
    '/tools/build.mjs',
    '/../index.js',
    '/%2e%2e%2f.env',
    '/step-supply.html/',
  ]) {
    assert.equal((await fetch(url + path)).status, 404)
  }
  assert.equal((await fetch(url, { method: 'POST' })).status, 405)
  const head = await fetch(url + '/step-supply.html', { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(await head.text(), '')
})
