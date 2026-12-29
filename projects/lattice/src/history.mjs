import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { indexProject, isExcludedDirectory, isSettingsFile, isSourceFile } from './indexer.mjs'
import { HistoryError, MiB, missingFile, openStore, validName } from './git-store.mjs'

const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0
const reason = error => error instanceof HistoryError ? error.message : 'Git 数据不可读、缺失或超出限制'
const decode = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

async function commit(repo, id) {
  const data = await repo.read(id, 'commit')
  const split = data.indexOf('\n\n')
  if (split < 0) throw new HistoryError('提交记录缺少消息分隔符')
  const header = data.toString('utf8', 0, split)
  const tree = /^tree ([a-f0-9]{40})$/m.exec(header)?.[1]
  const parent = /^parent ([a-f0-9]{40})$/m.exec(header)?.[1]
  const timestamp = /^committer .* (-?\d+) [+-]\d{4}$/m.exec(header)?.[1]
  if (!tree || !timestamp) throw new HistoryError('提交元数据不完整')
  const date = new Date(Number(timestamp) * 1000).toISOString()
  const title = data.toString('utf8', split + 2, split + 2050).split(/\r?\n/, 1)[0]
    .replace(/[^\s<>@]+@[^\s<>@]+/g, '[邮箱]')
    .replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, ' ').trim()
  return { id, date, tree, parent, subject: [...title].slice(0, 160).join('') }
}

// Reuse immutable trees between adjacent commits, with separate limits for
// unique entries and traversal (a tree may be referenced at multiple paths).
function treeReader(repo, warnings) {
  const cache = new Map()
  let entriesLeft = 220000
  let visitsLeft = 2000000
  async function entries(id) {
    if (cache.has(id)) return cache.get(id)
    const data = await repo.read(id, 'tree')
    const result = []
    let pos = 0
    while (pos < data.length) {
      if (--entriesLeft < 0) throw new HistoryError('Git 目录条目过多')
      const space = data.indexOf(32, pos)
      const nul = data.indexOf(0, space + 1)
      if (space <= pos || nul <= space + 1 || nul + 21 > data.length) throw new HistoryError('Git 目录数据无效')
      const mode = data.toString('ascii', pos, space)
      let name
      try {
        name = decode.decode(data.subarray(space + 1, nul))
      } catch {
        warnings.add('已跳过非 UTF-8 路径')
      }
      const oid = data.toString('hex', nul + 1, nul + 21)
      pos = nul + 21
      if (!name) continue
      if (!validName(name) || name.toLowerCase() === '.git') {
        warnings.add('已跳过不安全或系统不支持的路径')
        continue
      }
      if (mode === '40000' || mode === '040000') {
        if (!isExcludedDirectory(name)) result.push({ name, oid, directory: true })
      } else if (mode === '100644' || mode === '100755') {
        if (isSourceFile(name)) result.push({ name, oid })
        else if (isSettingsFile(name)) result.push({ name, oid, settings: true })
      }
      // Symlinks, submodules and unknown Git modes are deliberately skipped.
    }
    cache.set(id, result)
    return result
  }
  return async (root, { settings = false, visible } = {}) => {
    const files = new Map()
    async function walk(tree, prefix, depth) {
      if (depth > 64 || --visitsLeft < 0) throw new HistoryError('Git 目录遍历达到上限')
      for (const entry of await entries(tree)) {
        if (--visitsLeft < 0) throw new HistoryError('Git 目录遍历达到上限')
        const path = prefix + entry.name
        if (path.length > 4096) {
          warnings.add('已跳过过长路径')
          continue
        }
        if (entry.directory) await walk(entry.oid, path + '/', depth + 1)
        else if ((!entry.settings || settings) && (!visible || visible.has(path))) {
          if (files.size >= 16000) throw new HistoryError('Git 源文件与配置文件数量达到上限')
          files.set(path, entry.oid)
        }
      }
    }
    await walk(root, '', 0)
    return files
  }
}

async function changesFromHead(repo, snapshot, head, warnings) {
  const changes = []
  const visible = new Set(snapshot.files.map(file => file.path))
  const digests = new Map()
  let failures = 0
  for (const file of snapshot.files) {
    const oid = head.get(file.path)
    if (!oid) {
      changes.push({ path: file.path, status: 'added' })
      continue
    }
    if (failures >= 12) continue
    try {
      if (!digests.has(oid)) {
        const blob = await repo.read(oid, 'blob')
        digests.set(oid, createHash('sha256').update(blob).digest('hex').slice(0, 16))
      }
      if (digests.get(oid) !== file.hash) changes.push({ path: file.path, status: 'modified' })
    } catch {
      warnings.add('部分 HEAD 文件不可读或过大，已跳过对应内容比较')
      if (++failures >= 12) warnings.add('连续读取异常过多，已停止比较其余已跟踪文件')
    }
  }
  // Absence from the snapshot alone can mean ignored, oversized or unreadable.
  for (const path of head.keys()) {
    if (!visible.has(path) && await missingFile(repo.root, path)) {
      visible.add(path)
      changes.push({ path, status: 'deleted' })
    }
  }
  changes.sort((a,b) => compare(a.path, b.path))
  return { visible, changes }
}

function countActivity(commits, warnings) {
  const touches = new Map()
  const cochanges = new Map()
  for (const { paths, date } of commits) {
    for (const path of paths) {
      if (!touches.has(path)) touches.set(path, { path, commits: 0, lastDate: date })
      touches.get(path).commits++
    }
    if (paths.length > 40) {
      warnings.add('单次涉及超过 40 个文件的提交不计入共同变更统计')
      continue
    }
    for (let i = 0; i < paths.length; i++) {
      for (let j = i + 1; j < paths.length; j++) {
        const a = paths[i], b = paths[j]
        const key = a + '\0' + b
        if (!cochanges.has(key)) cochanges.set(key, { a, b, together: 0 })
        cochanges.get(key).together++
      }
    }
  }
  const hotspots = [...touches.values()].sort((a,b) =>
    b.commits - a.commits || compare(b.lastDate, a.lastDate) || compare(a.path, b.path))
  const pairs = [...cochanges.values()].filter(pair => pair.together >= 2)
    .sort((a,b) => b.together - a.together || compare(a.a,b.a) || compare(a.b,b.b))
  if (pairs.length > 200) warnings.add('共同变更仅展示排名前 200 的文件对')
  return { hotspots, pairs: pairs.slice(0, 200) }
}

export async function historyReport(root, snapshot, { limit = 80 } = {}) {
  const warnings = new Set()
  try {
    const repo = await openStore(root)
    const readTree = treeReader(repo, warnings)
    let current = await commit(repo, repo.head)
    let files = await readTree(current.tree)
    const { visible, changes } = await changesFromHead(repo, snapshot, files, warnings)
    const commits = []
    const count = Number.isSafeInteger(limit) ? Math.max(1, Math.min(200, limit)) : 80
    let pathBytes = 0
    for (let i = 0; i < count; i++) {
      try {
        const parent = current.parent ? await commit(repo, current.parent) : null
        const previous = parent ? await readTree(parent.tree, { visible }) : new Map()
        const paths = []
        for (const path of visible) {
          if (files.get(path) !== previous.get(path)) paths.push(path)
        }
        paths.sort(compare)
        pathBytes += paths.reduce((bytes, path) => bytes + Buffer.byteLength(path) + 3, 0)
        if (pathBytes > 4 * MiB && commits.length) {
          warnings.add('提交路径数据过大，已截断历史')
          break
        }
        const { id, date, subject } = current
        commits.push({ id, date, subject, paths })
        if (!parent) break
        if (i === count - 1) warnings.add('仅分析最近 ' + count + ' 个第一父链提交')
        files = previous
        current = parent
      } catch (error) {
        warnings.add('历史已截断。' + reason(error))
        break
      }
    }
    return { available: true, branch: repo.branch, head: repo.head, commits, changes,
      ...countActivity(commits, warnings), warnings: [...warnings] }
  } catch (error) {
    return { available: false, reason: reason(error), branch: '', head: '', commits: [], hotspots: [],
      pairs: [], changes: [], warnings: [...warnings] }
  }
}

function inside(root, path) {
  const rel = relative(root, path)
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
}

// Only materialize source/config blobs into a fresh private directory.
// Reuse the normal indexer to keep aliases and language resolution identical.
async function materialize(repo, files, warnings) {
  const temp = await realpath(tmpdir())
  if (inside(repo.root, temp)) throw new HistoryError('系统临时目录位于目标项目内，已取消历史快照')
  const dir = await mkdtemp(join(temp, 'lattice-head-'))
  try {
    let left = 128 * MiB
    for (const [path, oid] of files) {
      const file = join(dir, path)
      if (!inside(dir, file)) throw new HistoryError('历史文件路径无效')
      const data = await repo.read(oid, 'blob')
      if (data.length > 2 * MiB) {
        warnings.add('HEAD 中部分文件超过 2 MiB，已跳过')
        continue
      }
      left -= data.length
      if (left < 0) throw new HistoryError('HEAD 文件总量超出 128 MiB')
      const parent = dirname(file)
      await mkdir(parent, { recursive: true, mode: 0o700 })
      if ((await realpath(parent)) !== parent) throw new HistoryError('临时目录路径冲突')
      await writeFile(file, data, { flag: 'wx', mode: 0o600 })
    }
    return await indexProject(dir)
  } finally {
    if (dirname(dir) !== temp || (await realpath(dir)) !== dir) throw new HistoryError('无法安全清理临时快照')
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}

export async function headSnapshot(root) {
  const warnings = new Set()
  try {
    const repo = await openStore(root)
    const current = await commit(repo, repo.head)
    const files = await treeReader(repo, warnings)(current.tree, { settings: true })
    const snapshot = await materialize(repo, files, warnings)
    for (const message of snapshot.warnings) warnings.add(message)
    return { snapshot, head: repo.head, branch: repo.branch, warnings: [...warnings] }
  } catch (error) {
    warnings.add(reason(error))
    return { snapshot: null, head: '', branch: '', warnings: [...warnings] }
  }
}
