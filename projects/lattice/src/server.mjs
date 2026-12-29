import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { readFile, realpath, stat, open } from 'node:fs/promises'
import { isAbsolute, relative, resolve, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createSession } from './session.mjs'
import { createLibrary } from './library.mjs'

const base = dirname(fileURLToPath(import.meta.url))
const web = join(base, '..', 'web')
const types = { css: 'text/css', mjs: 'text/javascript', svg: 'image/svg+xml', html: 'text/html' }
async function source(root, path, session) {
  if (!session.has(path)) return
  const full = resolve(root, path)
  const actual = await realpath(full)
  const rel = relative(root, actual)
  if (relative(actual, full) !== '' || !rel || isAbsolute(rel) || rel.split(/[\\/]/)[0] === '..') return
  const file = await open(actual, 'r')
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size > 2 * 1024 * 1024) return
    const bytes = Buffer.alloc(info.size)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    return bytes.toString('utf8', 0, offset)
  } finally {
    await file.close()
  }
}

export async function serve(directory = '.', port = 4173, watchFiles = true, canStop = false) {
  const root = await realpath(directory)
  if (!(await stat(root)).isDirectory()) throw new Error('需要项目文件夹')
  const token = randomUUID()
  let host, session
  const library = await createLibrary(root,resolve(base,".."))
  const server = createServer(async (req, res) => {
    const send = (code, text, type = 'text/plain') => {
      res.writeHead(code, { 'Content-Type': type + '; charset=utf-8' })
      res.end(text)
    }
    const json = (obj) => send(200, JSON.stringify(obj), 'application/json')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
    )
    if (
      req.headers.host !== host ||
      (req.headers.origin && req.headers.origin !== 'http://' + host) ||
      (req.headers['sec-fetch-site'] &&
        !['same-origin', 'none'].includes(req.headers['sec-fetch-site']) &&
        !(
          req.url === '/' &&
          req.method === 'GET' &&
          req.headers['sec-fetch-mode'] === 'navigate' &&
          req.headers['sec-fetch-dest'] === 'document'
        ))
    )
      return send(403, 'Forbidden')
    try {
      const url = new URL(req.url, 'http://' + host)
      const path = url.pathname
      if (path.startsWith('/api/')) {
        if (req.headers['x-lattice-session'] !== token) return send(403, '请刷新页面以重新连接服务')
        // @lattice-route POST /api/stop
        if (path === '/api/stop' && canStop && req.method === 'POST') {
          res.once('finish', () => {
            server.close()
            server.closeIdleConnections()
            session.close()
          })
          return json({ closed: true })
        }
        // @lattice-route POST /api/refresh
        if (path === '/api/refresh' && req.method === 'POST') {
          session.refresh()
          return json(session.status())
        }
        if (req.method !== 'GET' || path === '/api/refresh') return send(405, 'Method not allowed')
        // @lattice-route GET /api/status
        if (path === '/api/status') return json({ ...session.status(), canStop,hasRelease:library.hasRelease })
        // @lattice-route GET /api/history
        // @lattice-route GET /api/head
        // @lattice-route GET /api/release
        if(['/api/history','/api/head','/api/release'].includes(path)) {
          if(!session.current)return send(503,'尚未完成索引')
          return json(await library.get(path.slice(5),session.current))
        }
        // @lattice-route GET /api/snapshot
        if (path === '/api/snapshot')
          return session.current ? json(session.current) : send(503, '尚未完成索引')
        // @lattice-route GET /api/source
        if (path === '/api/source') {
          const code = await source(root, url.searchParams.get('path'), session)
          return code === undefined ? send(404, '未收录的文件') : json({ code })
        }
      }
      if (req.method !== 'GET') return send(405, 'Method not allowed')
      const shared = ['/src/analysis.mjs', '/src/context.mjs', '/src/rules.mjs','/src/architecture.mjs','/src/signals.mjs','/src/endpoints.mjs','/src/review.mjs','/src/snapshot.mjs'].includes(path)
      const name = shared ? path.slice(5) : path === '/' ? 'index.html' : path.slice(1)
      if (!/^[a-z][a-z-]*\.(mjs|css|svg|html)$/.test(name)) return send(404, 'Not found')
      const file = shared ? join(base, name) : join(web, name)
      const text = await readFile(file, 'utf8')
      return send(
        200,
        name === 'index.html' ? text.replace('__SESSION__', token) : text,
        types[name.split('.').pop()]
      )
    } catch (e) {
      send(e.code === 'ENOENT' ? 404 : 400, '无法读取，请刷新索引')
    }
  })
  await new Promise((ok, fail) => {
    server.once('error', fail)
    server.listen(port, '127.0.0.1', ok)
  })
  host = '127.0.0.1:' + server.address().port
  session = createSession(root, watchFiles)
  return {
    url: 'http://' + host,
    session,
    async close() {
      const done = new Promise((ok) => server.close(ok))
      server.closeAllConnections()
      await session.close()
      await done
    },
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    let directory,
      port = 4173,
      watchFiles = true
    const args = process.argv.slice(2)
    while (args.length) {
      const flag = args.shift()
      if (flag === '--port') port = Number(args.shift())
      else if (flag === '--no-watch') watchFiles = false
      else if (flag === '--help') {
        console.log('node src/server.mjs [项目目录] [--port 4173] [--no-watch]')
        process.exit(0)
      } else if (!directory && !flag.startsWith('-')) directory = flag
      else throw new Error('未知参数 ' + flag)
    }
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('端口无效')
    const app = await serve(directory, port, watchFiles)
    console.log('Lattice  ' + app.url + '  ·  ' + app.session.status().project)
    app.session.subscribe((s) => {
      if (s.error) console.error(s.error)
    })
    process.once('SIGINT', () => app.close())
    process.once('SIGTERM', () => app.close())
  } catch (e) {
    console.error(e.code === 'EADDRINUSE' ? '端口被占用，请用 --port 指定其他端口' : e.message)
    process.exitCode = 1
  }
}
