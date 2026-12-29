import { build } from 'esbuild'
import { createHash } from 'node:crypto'
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises'
import { workerPlugin } from './worker.mjs'
const utf8 = (p) => readFile(p, 'utf8')
await mkdir('dist', { recursive: true })
const licenses = [
  await utf8('LICENSE'),
  'saxes 6.0.0 / https://github.com/lddubeau/saxes/blob/v6.0.0/LICENSE\n' +
    (await utf8('docs/LICENSE-saxes.txt')),
]
for (const pkg of [
  'fflate',
  'lucide',
  'pdf-lib',
  'pdfjs-dist',
  'xmlchars',
  'papaparse',
  'pako',
  'tslib',
  'diff',
  '@pdf-lib/standard-fonts',
  '@pdf-lib/upng',
  'pdfjs-dist/cmaps',
  'pdfjs-dist/wasm',
  'pdfjs-dist/standard_fonts',
]) {
  const base = 'node_modules/' + pkg + '/'
  const files = (await readdir(base)).filter((s) => /^licen[cs]e|^copyright/i.test(s))
  if (!files.length) console.log('Check license', pkg)
  for (const f of files) licenses.push(pkg + ' / ' + f + '\n' + (await utf8(base + f)))
}
const third = licenses.join('\n\n-----------------------------\n\n')
const script = (
  await build({
    entryPoints: ['src/app.js'],
    platform: 'browser',
    target: 'es2022',
    format: 'esm',
    minify: true,
    legalComments: 'inline',
    write: false,
    bundle: true,
    plugins: [workerPlugin],
  })
).outputFiles[0].text
  .replace(/<\/script/gi, '<\\/script')
  .replaceAll('\r\n', '\n')
const hash = createHash('sha256').update(script).digest('base64')
const css = await utf8('src/app.css')
const csp = `default-src 'none'; base-uri 'none'; script-src 'sha256-${hash}' 'wasm-unsafe-eval' blob:; style-src 'unsafe-inline'; worker-src blob:; img-src data: blob:; font-src data: blob:; connect-src blob:; form-action 'none'; object-src 'none'`
const page = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="referrer" content="no-referrer">
<meta name="theme-color" content="#f8f9fb">
<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(await utf8('public/mark.svg'))}">
<title>回读 Readback · AI 资料抽查</title>
<style>${css}</style></head><body><div id="app"><p class="loading">正在启动回读… 请使用新版 Chrome 或 Edge 打开。</p></div>
<input type="file" id="sessionfile" accept=".readback,.json" hidden>
<dialog id="modal" aria-labelledby="modalTitle"></dialog>
<div id="toast" role="status" aria-live="polite"></div>
<template id="credits">${third.replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</template>
<script type="module">${script}</script></body></html>`
await writeFile('dist/Readback.html', page)
await writeFile('dist/THIRD-PARTY.txt', third)
console.log('Readback offline HTML', Buffer.byteLength(page), 'bytes')
