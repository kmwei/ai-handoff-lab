/** Package the static build, worked example and sources. Never recurse through the workspace. */
import { readFile, writeFile, readdir, lstat } from 'node:fs/promises'
import { zipSync, unzipSync } from 'fflate'
import { createHash } from 'node:crypto'
import { strict as assert } from 'node:assert'
const paths = [
  'LICENSE',
  'README.md',
  'requirements-test.txt',
  'package.json',
  'package-lock.json',
  '.gitignore',
  'dist/Readback.html',
  'dist/Readback-trial.html',
  'dist/Readback-trial.readback',
  'dist/THIRD-PARTY.txt',
]
for (const dir of ['tools', 'tests', 'src', 'public', 'docs', 'samples']) {
  const entries = await readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    if (
      entry.isFile() &&
      /^[a-z0-9.-]+\.(js|css|svg|txt|md|mjs|py)$/i.test(entry.name.replaceAll('_', '-'))
    ) {
      paths.push(dir + '/' + entry.name)
    }
  }
}
const files = {}
for (const path of paths.sort()) {
  assert((await lstat(path)).isFile())
  files['Readback/' + path] = new Uint8Array(await readFile(path))
}
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const checks = Object.entries(files).map(
  ([name, data]) => hash(data) + '  ' + name.slice('Readback/'.length),
)
files['Readback/SHA256SUMS.txt'] = new TextEncoder().encode(checks.join('\n') + '\n')
const payload = zipSync(files, { level: 6 })
const target = 'dist/Readback-project.zip'
await writeFile(target, payload, { flag: 'wx' })
const unpacked = unzipSync(new Uint8Array(await readFile(target)))
assert.deepEqual(Object.keys(unpacked).sort(), Object.keys(files).sort())
for (const [name, data] of Object.entries(files)) {
  assert.equal(hash(data), hash(unpacked[name]))
}
console.log(target, payload.length, 'bytes', Object.keys(files).length, 'files verified')
