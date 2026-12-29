import { labels, counts } from './session.js'
import { diffChars } from 'diff'
export const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
function aligned(p, old) {
  const excerpt = old ? p.previousExcerpt : p.excerpt
  const key = old ? p.previous : p.expected
  if (!key || p.mode === 'code' || !excerpt) return key || ''
  const index = excerpt.indexOf(key, Math.max(0, excerpt.indexOf(p.anchor) + p.anchor.length))
  if (index < 0) return key
  const text = excerpt.slice(index)
  if (/[。.!！？?；;]$/u.test(key)) return key
  const boundary = text.slice(key.length).search(/[，,。!！？?；;\n]/u)
  if (boundary >= 0 && boundary <= 16) return text.slice(0, key.length + boundary + 1)
  return key + (text.length > key.length ? '…' : '')
}
export function comparison(r) {
  const old = aligned(r, true),
    current = aligned(r, false)
  if (!old) return { current: esc(current), old: '' }
  const diff = diffChars(old, current)
  const paint = (side) =>
    diff
      .map((part) => {
        if (side === 'old' ? part.added : part.removed) return ''
        return part.added || part.removed ? '<ins>' + esc(part.value) + '</ins>' : esc(part.value)
      })
      .join('')
  return { old: paint('old'), current: paint('current') }
}
export function save(blob, name) {
  const url = URL.createObjectURL(blob),
    link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}
export const textblob = (content, mime = 'text/plain') =>
  new Blob([content], { type: mime + ';charset=utf-8' })
export function htmlReport(session, history, privateInfo = false) {
  const { rows } = history.at(-1),
    c = counts(rows)
  const isCode = session.mode === 'code'
  const channelStats = !isCode
    ? ''
    : ['text', 'image']
        .map((channel) => {
          const group = rows.filter((r) => r.channel === channel)
          return (
            (channel === 'text' ? '文字码' : '图片码') + '命中 ' + counts(group).hit + ' / ' + group.length
          )
        })
        .join('　')
  const title = session.demo ? '回读 · 模拟示例' : '回读 · 抽查记录'
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${title}</title>
  <style>body{color:#21273b;margin:5% auto;padding:0 6%;max-width:840px;font:15px/1.75 system-ui,sans-serif}h1{letter-spacing:-.04em}
  small,footer{color:#61677b}b{color:#3244d7}strong{font-size:24px}article{padding:1em 0;border-bottom:1px solid #ddd;break-inside:avoid}span{float:right;color:#9f5612}span.hit{color:#087968}main{padding:1.5em;border-radius:16px;background:#f3f5ff;margin:2em 0}p{overflow-wrap:anywhere;white-space:pre-wrap}footer{margin:2em 0}</style></head>
  <body><b>READBACK　/　回读</b>　<small>${new Date().toISOString().slice(0, 10)}</small>
  <h1>${session.demo ? '模拟示例 · ' : ''}${isCode ? 'PDF 图文回读' : '原文回读'}抽查</h1>
  ${privateInfo ? `<p>${esc(session.name)}${session.oldName ? '　对照旧版　' + esc(session.oldName) : ''}</p>` : ''}
  <main><strong>${c.hit} / ${rows.length} 处命中</strong>${isCode ? `<p>${channelStats}</p>` : ''}<p>${history.length} 轮核对，覆盖 ${new Set(rows.map((r) => r.index)).size} / ${session.total} 个位置。${isCode ? '仅检查测试副本的文字码和图片码。' : '结果取自这次答复与本地原文的比对。'}没有命中也可能源于格式、转述或拒答。无法据此判断全文理解或先前回答是否正确。</p></main>
  ${rows
    .map(
      (
        r,
      ) => `<article><span class="${r.status}">${esc(labels[r.status])}</span><b>${esc(r.id)}</b>　${privateInfo ? esc(r.label) : '位置 ' + (r.index + 1) + (isCode ? (r.channel === 'text' ? ' · 文字' : ' · 图像') : '')}　<small>第 ${r.round} 轮</small>
  ${privateInfo ? `<p>定位原文　${esc(r.anchor || r.label)}\n当前参考　${esc(r.expected)}\n${r.previous ? '旧版参考　' + esc(r.previous) + '\n' : ''}实际答复　${esc(r.actual) || '—'}</p>` : ''}</article>`,
    )
    .join('')}
  <footer>${privateInfo ? '含原文片段和回复，分享前请检查。' : '本页省略了文件名、原文和答复内容。'}回读工具在本地生成本记录，未验证答复来源。</footer></body></html>`
}
