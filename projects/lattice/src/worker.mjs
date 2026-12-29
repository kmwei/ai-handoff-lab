import { parentPort, workerData } from 'node:worker_threads'
import { realpath, stat } from 'node:fs/promises'
import { indexProject } from './indexer.mjs'

const cache = new Map()
const initial = await stat(workerData, { bigint: true })
async function checkRoot() {
  const current = await stat(workerData, { bigint: true })
  if (
    current.dev !== initial.dev ||
    current.ino !== initial.ino ||
    (await realpath(workerData)) !== workerData
  )
    throw new Error('项目目录已被替换，请重新启动')
}
parentPort.on('message', async () => {
  try {
    const start = performance.now()
    await checkRoot()
    const snapshot = await indexProject(workerData, { cache })
    await checkRoot()
    parentPort.postMessage({ snapshot, duration: Math.round(performance.now() - start) })
  } catch (error) {
    parentPort.postMessage({ error: error.message })
  }
})
