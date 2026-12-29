import test from 'node:test'
import assert from 'node:assert/strict'
import app from './index.js'
import { clusters, includesPhrase } from './core.js'
const make = () => app.prepare(app.example).context
test('emoji and composed character count as visual clusters', () => {
  assert.equal(clusters('e\u0301👩🏽‍💻🇨🇳').length, 3)
})
test('does not mistake another amount for the requested one', () => {
  for (const str of ['500人', '前150名', '50.5', '-50', '50%'])
    assert.equal(includesPhrase(str, '50'), false)
  assert.equal(includesPhrase('限前50名', '50'), true)
})
test('a separated qualifier, a missing restriction and a pass are independent', () => {
  const c = make(),
    r = app.evaluate(c, app.demo(c))
  assert.equal(r.metrics[0].value, '1 / 3')
  assert.ok(r.metrics[1].value > 0)
  assert.equal(r.metrics[2].value, 1)
  assert.ok(!r.followup.includes('V02'))
  assert.match(r.downloads[0].data, /V02/)
})
test('replace only unresolved variants, converge to all clear', () => {
  const c = make()
  const text = '限会员免费借阅，前50名赠送书签。'
  const updated = app.merge(c, app.demo(c), 'V03 | ' + text + '\nV01 | ' + text)
  assert.equal(app.evaluate(c, updated).status, 'ok')
  assert.throws(() => app.merge(c, updated, 'V01 | x'))
})
test('invalid setup, repeated answer and missing variant', () => {
  for (const bad of [{ cuts: '-1' }, { pairs: 'x' }, { count: 0 }, { pairs: 'x|x' }])
    assert.throws(() => app.prepare({ ...app.example, ...bad }))
  assert.throws(() => app.evaluate(make(), 'V01 | a\nV01 | b'))
  assert.equal(app.evaluate(make(), 'V02 | x').metrics[2].value, 3)
})
