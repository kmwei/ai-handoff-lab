import { Worker } from 'node:worker_threads'
import { watch } from 'node:fs'
import { createHash } from 'node:crypto'
import { basename } from 'node:path'

// Serialize rebuilds. An edit during a scan always schedules a trailing scan.
export function createSession(root, watchFiles = true) {
  let current,
    worker,
    watcher,
    timer,
    running = false,
    dirty = false,
    closed = false,
    error,
    watchError
  let paths = new Set()
  const project = basename(root) || root
  const id = createHash('sha256').update(root).digest('hex').slice(0, 24)
  const listeners = new Set()
  function status() {
    return {
      project,
      id,
      watching: !!watcher,
      watchError,
      running,
      error,
      revision: current?.revision || 0,
    }
  }
  function notify() {
    for (const listener of listeners) listener(status())
  }
  function finish(result) {
    if (closed) return
    running = false
    error = result.error
    if (result.snapshot) {
      const { snapshot, duration } = result
      current = {
        ...snapshot,
        project,
        id,
        revision: (current?.revision || 0) + 1,
        duration,
        timestamp: Date.now(),
      }
      paths = new Set(current.files.map((file) => file.path))
    }
    notify()
    if (dirty) queue()
  }
  function refresh() {
    if (closed) return
    clearTimeout(timer)
    if (running) {
      dirty = true
      return
    }
    dirty = false
    running = true
    error = undefined
    notify()
    if (!worker) {
      worker = new Worker(new URL('./worker.mjs', import.meta.url), { workerData: root })
      worker.on('message', finish)
      worker.on('error', (e) => {
        worker = undefined
        finish({ error: e.message })
      })
    }
    worker.postMessage('scan')
  }
  function queue() {
    clearTimeout(timer)
    timer = setTimeout(refresh, 500)
  }
  function watchFailed(e) {
    watcher?.close()
    watcher = undefined
    watchError = e.message
    notify()
  }
  if (watchFiles) {
    try {
      watcher = watch(root, { recursive: true }, (event, name) => {
        if(name && /^\.git[\\/](?:HEAD|packed-refs|refs[\\/]heads[\\/].+)$/i.test(name)){queue();return}
        if (
          name &&
          /(^|[\\/])(node_modules|\.git|dist|coverage|\.qa|\.cache|build|\.next)([\\/]|$)/i.test(name)
        )
          return
        if (!name || event === 'rename' || /\.(?:[cm]?[jt]sx?|pyi?|go|rs|mod|toml|gitignore|json)$/i.test(name)) queue()
      })
      watcher.on('error', watchFailed)
    } catch (e) {
      watchFailed(e)
    }
  }
  refresh()
  return {
    status,
    refresh,
    get current() {
      return current
    },
    has: (path) => paths.has(path),
    subscribe(listener) {
      listeners.add(listener)
      listener(status())
      return () => listeners.delete(listener)
    },
    async close() {
      closed = true
      clearTimeout(timer)
      watcher?.close()
      listeners.clear()
      await worker?.terminate()
    },
  }
}
