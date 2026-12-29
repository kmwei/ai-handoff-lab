import { build } from 'esbuild'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { apps, escape, validate } from '../shared/catalog.js'

const targets = process.argv.slice(2)
if (targets.some((id) => !apps.some((x) => x.id === id))) throw Error('Unknown app')
const dir = 'dist/'
await mkdir(dir, { recursive: true })
const css = await readFile('shared/style.css', 'utf8')
const license = await readFile('LICENSE', 'utf8')
const notices = (
  await Promise.all(
    ['lucide', 'papaparse', 'fflate'].map(
      async (dep) => dep + '\n\n' + (await readFile('node_modules/' + dep + '/LICENSE', 'utf8'))
    )
  )
).join('\n\n')
await writeFile(dir + 'LICENSE.txt', license)
await writeFile(dir + 'THIRD-PARTY.txt', notices)
const catalog = []
async function bundle(id, title, gallery = false) {
  const result = await build({
    entryPoints: [gallery ? 'shared/gallery.js' : 'shared/app.js'],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    write: false,
    legalComments: 'inline',
    plugins: [
      {
        name: 'handoff',
        setup(b) {
          b.onResolve({ filter: /^virtual:app$/ }, () => ({ path: resolve('apps/' + id + '/index.js') }))
          b.onResolve({ filter: /^virtual:catalog$/ }, () => ({ path: 'catalog', namespace: 'items' }))
          b.onLoad({ filter: /.*/, namespace: 'items' }, () => ({
            loader: 'json',
            contents: JSON.stringify(catalog),
          }))
        },
      },
    ],
  })
  const script = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script').replace(/\r\n?/g, '\n')
  const hash = createHash('sha256').update(script).digest('base64')
  const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; img-src blob: data:; form-action 'none'; connect-src 'none'; object-src 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="icon" href="data:,"><title>${escape(title)}</title><style>${css}</style></head>
<body><div id="app">加载本地项目中，请使用支持 JavaScript 的现代浏览器。</div><dialog></dialog><div hidden id="toast" role="status"></div><div hidden id="loader" role="status">本机处理中…</div>
<template id="licenses">${escape(license + '\n\n' + notices)}</template>
<script type="module">${script}</script></body></html>`
  await writeFile(dir + id + '.html', html)
  console.log(id, Math.ceil(Buffer.byteLength(html) / 1024) + ' KiB')
}
for (const row of apps) {
  if (targets.length && !targets.includes(row.id)) continue
  const app = validate((await import('../apps/' + row.id + '/index.js')).default)
  if (app.id !== row.id) throw Error('Wrong entry ' + row.id)
  const { name, en, tagline, description } = app
  catalog.push({ ...row, name, en, tagline, description })
  await bundle(row.id, name + ' · ' + en + ' | AI Handoff Lab')
}
if (!targets.length) await bundle('index', 'AI Handoff Lab · 10 个离线核对工具', true)
