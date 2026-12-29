import test from 'node:test'
import assert from 'node:assert/strict'
import { unzipSync } from 'fflate'
import app from './index.js'
import { assess, checkFiles, imageType, merge, plan, prompt, resultFiles } from './core.js'

function setup(repeat = true) {
  const files = Array.from({ length: 7 }, (_, i) => ({
    name: i === 0 ? '=UNTRUSTED.png' : '../../同名.png',
    ext: 'png',
    blob: new Blob([Uint8Array.of(i, 1, 2)]),
  }))
  const entries = plan(files.length, 4, repeat)
  const context = { entries, files, rule: '留白' }
  const line = (e, vote = '留') => e.id + ' | ' + vote + ' | 留白充足'
  return { entries, context, line, rows: entries.map((e) => line(e)) }
}

test('two anonymous rounds are complete permutations with different cells including uneven last sheets', () => {
  for (const rng of [Math.random, () => 0.999])
    for (const c of [4, 6, 9])
      for (let n = 2; n <= 48; n++) {
        const all = plan(n, c, true, rng)
        assert.equal(new Set(all.map((e) => e.id)).size, 2 * n)
        for (let k = 0; k < n; k++) {
          const pair = all.filter((e) => e.index === k)
          assert.equal(pair.length, 2)
          assert.notEqual(pair[0].slot, pair[1].slot)
          assert.notEqual(pair[0].name, pair[1].name)
        }
      }
})

test('all chosen bytes round-trip with unique safe names, CSV guards formulae', async () => {
  const { entries, context, rows } = setup()
  assert.doesNotMatch(prompt(entries, '留白'), /UNTRUSTED|同名/)
  const report = assess(context, rows.join('\n'))
  assert.equal(report.picks.length, 7)
  const [zip, csv] = await resultFiles(report)
  const files = unzipSync(zip.data)
  assert.equal(Object.keys(files).length, 7)
  for (const [i, [name, bytes]] of Object.entries(files).entries()) {
    assert.doesNotMatch(name, /[\\/]/)
    assert.deepEqual([...bytes], [i, 1, 2])
  }
  assert.match(csv.data, /'=UNTRUSTED/)
})

test('contradictory votes, duplicates, missing and foreign IDs stay separate from valid picks', async () => {
  const { context, entries, line, rows } = setup()
  const b = entries.findIndex((e) => e.index === entries[0].index && e.round === 'B')
  rows[b] = line(entries[b], '弃')
  rows.push(rows[1], line(entries[2], '弃'), 'F0000-000 | 留 | 无对应图')
  rows[3] = ''
  rows[4] = line(entries[4], '待定')
  const report = assess(context, rows.join('\n'))
  assert.equal(report.flips, 1)
  assert.equal(report.missing, 1)
  assert.equal(report.extra.length, 1)
  assert.equal(report.picks.length, 2)
  assert.match(report.rows[entries[1].index].problem, /重复/)
  assert.match(report.rows[entries[2].index].problem, /同号冲突/)
  const result = await app.evaluate(context, rows.join('\n'))
  assert.ok(result.followup.includes(entries[3].id))
  assert.ok(!result.followup.includes(entries[5].id))
  assert.equal(result.status, 'warn')
})

test('supplements only replace unsettled entries, never overwrite completed picks', () => {
  const { context, entries, rows } = setup(false)
  const partial = rows.slice(1).join('\n')
  assert.throws(() => merge(context, partial, rows[1]), /不接受/)
  assert.throws(() => merge(context, partial, 'F0000-111 | 留 | 未知'), /未知/)
  const complete = merge(context, partial, rows[0])
  assert.equal(assess(context, complete).picks.length, 7)
  const malformed = entries[0].id + ' | 留 | 弃 | 说明'
  assert.equal(assess(context, malformed).picks.length, 0)
})

test('file count, type, size and malformed receipt safeguards', async () => {
  assert.throws(() => checkFiles([]), /48/)
  assert.throws(() => checkFiles([{ size: 0 }, { size: 2 }]), /空/)
  assert.throws(() => checkFiles(Array(20).fill({ size: 4 * 1024 ** 2 })), /总量/)
  await assert.rejects(imageType(new Blob(['<svg>'])), /JPEG/)
  assert.equal(await imageType(new Blob([Uint8Array.of(255, 216, 255)])), 'jpg')
  const { context } = setup()
  assert.throws(() => assess(context, '1'.repeat(100001)), /10 万/)
})
