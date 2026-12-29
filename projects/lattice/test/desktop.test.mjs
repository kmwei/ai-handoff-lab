import { test } from 'node:test'
import assert from 'node:assert/strict'
import { serve } from '../src/server.mjs'

test('only desktop sessions opt in to local shutdown, even with a valid session', async (t) => {
  for (const canStop of [false, true]) {
    const app = await serve(import.meta.dirname, 0, false, canStop)
    t.after(() => app.close())
    const page = await fetch(app.url)
    const headers = {
      'x-lattice-session': (await page.text()).match(/name="session" content="([^"]+)"/)[1],
    }
    const status = await (await fetch(app.url + '/api/status', { headers })).json()
    assert.equal(status.canStop, canStop)
    assert.equal((await fetch(app.url + '/api/stop', { method: 'POST' })).status, 403)
    const stop = await fetch(app.url + '/api/stop', { method: 'POST', headers })
    if (!canStop) assert.equal(stop.status, 405)
    else assert.equal((await stop.json()).closed, true)
  }
})
