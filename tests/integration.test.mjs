import { test } from 'node:test'
import assert from 'node:assert/strict'
import { access } from 'node:fs/promises'
import { apps, escape, validate } from '../shared/catalog.js'

test('ten unique applications, each documented and tested', async () => {
  assert.equal(new Set(apps.map((a) => a.id)).size, 10)
  assert.equal(apps.length, 10)
  for (const app of apps) {
    for (const filename of ['README.md', 'test.mjs', 'index.js'])
      await access('apps/' + app.id + '/' + filename)
  }
})
test('user text cannot close a textarea or insert HTML', () => {
  assert.equal(escape('</textarea><script>"hi"&'), '&lt;/textarea&gt;&lt;script&gt;&quot;hi&quot;&amp;')
})
for (const { id } of apps) {
  test(id + ' · form, prompts, built-in answer and review contract', async () => {
    const app = validate((await import('../apps/' + id + '/index.js')).default)
    assert.equal(app.id, id)
    const values = {}
    for (const f of app.fields) {
      const v = app.example[f.key] ?? f.default ?? (f.type === 'files' ? [] : '')
      if (f.required) assert.ok(String(v).trim(), f.key)
      if (f.type === 'select')
        assert.ok(
          f.options.some((o) => String(o.value) === String(v)),
          f.key
        )
      if (f.type === 'number' && v !== '') {
        assert.ok(Number(v) >= (f.min ?? -Infinity))
        assert.ok(Number(v) <= (f.max ?? Infinity))
      }
      values[f.key] = v
    }
    // Frame Vote creates real contact sheets using Canvas, exercised in browser_check.py.
    if (id === 'frame-vote') {
      assert.ok(app.fields.some((f) => f.type === 'files'))
      return
    }
    const prepared = await app.prepare(values)
    const messages = prepared.prompts ?? [{ text: prepared.prompt }]
    assert.ok(messages.length && messages.every((x) => x.text?.trim()))
    const reply = await app.demo(prepared.context)
    assert.ok(reply.trim().length)
    const result = await app.evaluate(prepared.context, reply)
    assert.ok(['warn', 'bad'].includes(result.status))
    assert.ok(result.title && result.summary)
    assert.ok(result.metrics.length >= 2 && result.metrics.length <= 4)
    for (const t of [prepared.table, result.table].filter(Boolean)) {
      assert.ok(t.rows.length)
      assert.ok(t.rows.every((row) => row.length === t.heads.length))
      if (t.states) assert.equal(t.rows.length, t.states.length)
    }
    const second = await app.evaluate(prepared.context, reply)
    assert.deepEqual(
      [second.status, second.table, second.metrics],
      [result.status, result.table, result.metrics]
    )
    for (const file of result.downloads || []) assert.ok(file.name && file.data)
  })
}
