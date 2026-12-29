import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { access } from 'node:fs/promises'
const port = Number(process.env.READBACK_PORT || 4186)
const file = new URL('../dist/Readback.html', import.meta.url)
await access(file)
const server = createServer((req, res) => {
  if (
    !['HEAD', 'GET'].includes(req.method) ||
    !['/', '/Readback.html'].includes(req.url) ||
    req.headers.host !== '127.0.0.1:' + port
  ) {
    res.writeHead(404).end()
    return
  }
  res.writeHead(200, {
    'Cache-Control': 'no-store',
    'Content-Type': 'text/html; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
  })
  if (req.method === 'HEAD') return res.end()
  createReadStream(file)
    .on('error', () => res.destroy())
    .pipe(res)
})
server.listen(port, '127.0.0.1', () => console.log(`回读 Readback  http://127.0.0.1:${port}/`))
