import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { apps } from '../shared/catalog.js'

export function server() {
  const files = new Set(['index', ...apps.map((a) => a.id)].map((id) => '/' + id + '.html'))
  return createServer(async (req, res) => {
    const route = req.url.split('?')[0]
    const page = route === '/' ? '/index.html' : route
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    if (!['GET', 'HEAD'].includes(req.method)) {
      res.writeHead(405, { Allow: 'GET, HEAD' })
      return res.end()
    }
    if (!files.has(page)) {
      res.writeHead(404)
      return res.end('Not found')
    }
    try {
      const content = await readFile(new URL('../dist' + page, import.meta.url))
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': content.length,
      })
      res.end(req.method === 'HEAD' ? undefined : content)
    } catch {
      res.writeHead(503)
      res.end('Run npm run build first.')
    }
  })
}
if (import.meta.main) {
  const port = Number(process.env.PORT || 4192)
  const s = server()
  s.listen(port, '127.0.0.1', () =>
    console.log('AI Handoff Lab  http://127.0.0.1:' + s.address().port + '/')
  )
}
