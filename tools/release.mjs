import { readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { zipSync, unzipSync, strToU8 } from 'fflate'
import { apps } from '../shared/catalog.js'

// Package an explicit allowlist. Ignore screenshots, fixtures, logs and user output.
const names = ['index.html', ...apps.map((x) => x.id + '.html'), 'LICENSE.txt', 'THIRD-PARTY.txt']
const files = {}
for (const name of names) files[name] = new Uint8Array(await readFile('dist/' + name))
files['START.txt'] = strToU8(
  [
    'AI Handoff Lab · 离线版',
    '解压到同一个目录，用新版 Chrome 或 Edge 打开 index.html。每个工具也能单独打开。',
    '先点「看示例结果」。换成自己的资料后，生成提问，发给你选择的 AI，再贴回回答进行核对。',
    '页面不会替你发送数据，关闭前请下载想保留的结果。复制、分享或上传前请检查隐私。',
    '示例使用模拟答复。结果只能说明已检查的规则，重要内容请人工复核。',
    'https://github.com/kmwei/ai-handoff-lab',
    'Extract all files, then open index.html in a modern browser. The interface is in Chinese.',
  ].join('\r\n')
)
const zip = zipSync(files, { level: 8, mtime: new Date(2026, 0, 1, 0, 0, 0) })
const contents = unzipSync(zip)
assert.deepEqual(Object.keys(contents).sort(), Object.keys(files).sort())
for (const name of Object.keys(files)) assert.deepEqual(contents[name], files[name])
const path = 'dist/AI-Handoff-Lab.zip'
await writeFile(path, zip)
console.log(
  path,
  zip.length,
  'bytes,',
  Object.keys(files).length,
  'entries, SHA256',
  createHash('sha256').update(zip).digest('hex')
)
