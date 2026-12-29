import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { serve } from '../src/server.mjs'

const root = resolve(process.argv[2] || '.')
const autoOpen = process.platform === 'win32' && !process.argv.includes('--headless')
let app
for (let port = 4173; port <= 4193; port++) {
  try {
    app = await serve(root, port, true, true)
    break
  } catch (error) {
    if (error.code !== 'EADDRINUSE') throw error
  }
}
if (!app) throw new Error('本地端口 4173 至 4193 都被占用')
console.log('Lattice · ' + app.session.status().project + '\n' + app.url + '\nCtrl+C 停止服务')
if (autoOpen)
  spawn('explorer.exe', [app.url], { windowsHide: true, stdio: 'ignore' }).on('error', () =>
    console.log('请打开 ' + app.url)
  )
process.once('SIGINT', () => app.close())
process.once('SIGTERM', () => app.close())
