// A bounded read-only subset of a local Git object database. Avoid invoking
// executables or resolving repository-supplied configuration, paths or hooks.
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { inflateSync } from 'node:zlib'

export const MiB = 1024 * 1024
const maxObject = 4 * MiB
const oidPattern = /^[0-9a-f]{40}$/
const invalid = 'Git 对象损坏或格式不受支持'

export class HistoryError extends Error {}
function check(condition, message = invalid) {
  if (!condition) throw new HistoryError(message)
}

export function validName(name) {
  if (!name || name === '.' || name === '..' || /[\\/\x00]/.test(name)) return false
  if (process.platform === 'win32' &&
    (/[<>:"|?*\x01-\x1f]|[. ]$/.test(name) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name))) return false
  return true
}

// Validate each component before descending. A Git symlink or a Windows
// junction is never a source of objects, refs, or information about deletions.
async function inspect(root, relative) {
  let path = root
  const parts = relative.split('/')
  for (const part of parts) {
    check(validName(part), '已拒绝不安全的 Git 路径')
    path = join(path, part)
    const info = await lstat(path)
    check(!info.isSymbolicLink(), 'Git 路径含符号链接，已跳过')
  }
  return path
}

export async function missingFile(root, relative) {
  try {
    await inspect(root, relative)
    return false
  } catch (error) {
    return error.code === 'ENOENT' || error.code === 'ENOTDIR'
  }
}

async function read(root, path, limit) {
  const file = await inspect(root, path)
  check((await realpath(file)) === file, 'Git 路径已改变')
  const fd = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const stat = await fd.stat()
    check(stat.isFile() && stat.size <= limit, 'Git 文件超过读取上限或不是普通文件')
    const data = Buffer.allocUnsafe(stat.size)
    let offset = 0
    while (offset < data.length) {
      const { bytesRead } = await fd.read(data, offset, data.length - offset)
      check(bytesRead > 0)
      offset += bytesRead
    }
    return data
  } finally {
    await fd.close()
  }
}

async function optional(root, path, limit) {
  try {
    return await read(root, path, limit)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

async function resolveHead(git) {
  const value = (await read(git, 'HEAD', 4096)).toString('utf8').trim()
  if (oidPattern.test(value)) return { head: value, branch: 'HEAD' }
  check(value.startsWith('ref: refs/heads/'), '不支持此 HEAD 引用')
  const ref = value.slice(5)
  check(!/[\x00-\x20:\\]/.test(ref) && ref.split('/').every(validName), '无效的分支引用')
  let head = (await optional(git, ref, 4096))?.toString('utf8').trim()
  if (!head) {
    const packed = await optional(git, 'packed-refs', 8 * MiB)
    head = packed?.toString('utf8').split(/\r?\n/).find(line => line.slice(41) === ref)?.slice(0, 40)
  }
  check(head, '当前分支尚无可读取的提交')
  check(oidPattern.test(head), '只支持 SHA-1 格式的本地 Git 仓库')
  return { head, branch: ref.slice('refs/heads/'.length) }
}

// Git pack index v2. Binary search the sorted OIDs directly in the index,
// without building a JavaScript heap object for every object in the repo.
function packOffset(index, id) {
  const start = 8 + 256 * 4
  check(index.length >= start + 40 && index.readUInt32BE() === 0xff744f63 && index.readUInt32BE(4) === 2)
  const count = index.readUInt32BE(start - 4)
  check(start + count * 28 + 40 <= index.length)
  const key = Buffer.from(id, 'hex')
  let lo = 0, hi = count
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    const cmp = index.compare(key, 0, 20, start + mid * 20, start + (mid + 1) * 20)
    if (!cmp) {
      const offset = index.readUInt32BE(start + count * 24 + mid * 4)
      check(offset < 0x80000000, 'Git 包超出读取上限')
      return offset
    }
    if (cmp < 0) lo = mid + 1
    else hi = mid
  }
  return null
}

// Apply Git's copy/insert delta format, validating all lengths before copying.
function applyDelta(base, delta, spend) {
  let i = 0
  const byte = () => delta.readUInt8(i++)
  function size() {
    let n = 0, scale = 1, b
    do {
      b = byte()
      n += (b & 127) * scale
      scale *= 128
      check(n <= maxObject && scale <= 2 ** 35)
    } while (b & 128)
    return n
  }
  check(size() === base.length)
  const length = size()
  spend(length)
  const output = Buffer.alloc(length)
  let written = 0
  while (i < delta.length) {
    const op = byte()
    check(op)
    if (op & 128) {
      let offset = 0, count = 0
      for (let b = 0; b < 4; b++) if (op & (1 << b)) offset += byte() * 256 ** b
      for (let b = 0; b < 3; b++) if (op & (16 << b)) count += byte() * 256 ** b
      if (!count) count = 65536
      check(offset + count <= base.length && written + count <= length)
      base.copy(output, written, offset, offset + count)
      written += count
    } else {
      check(i + op <= delta.length && written + op <= length)
      delta.copy(output, written, i, i + op)
      i += op
      written += op
    }
  }
  check(written === length)
  return output
}

function objectReader(git) {
  let indexes, bytesLeft = 256 * MiB, packBytes = 128 * MiB, reads = 24000
  function spend(size) {
    bytesLeft -= size
    check(bytesLeft >= 0, 'Git 解压总量达到上限')
  }
  async function loadIndexes() {
    const path = await inspect(git, 'objects/pack')
    const entries = await opendir(path)
    const result = []
    let left = 24 * MiB, scanned = 0
    for await (const entry of entries) {
      check(++scanned <= 1024, 'Git 包目录过大')
      if (!entry.isFile() || !/^pack-[a-f0-9]{40}\.idx$/.test(entry.name)) continue
      check(result.length < 32, 'Git 包数量达到上限')
      const path = 'objects/pack/' + entry.name
      const index = await read(git, path, left)
      left -= index.length
      result.push({ index, path: path.replace(/\.idx$/, '.pack') })
    }
    return result
  }
  async function unpack(pack, offset, depth) {
    check(depth <= 64 && offset >= 12 && offset < pack.length - 20)
    let pos = offset
    let b = pack.readUInt8(pos++)
    const kind = (b >> 4) & 7
    let length = b & 15, scale = 16
    while (b & 128) {
      b = pack.readUInt8(pos++)
      length += (b & 127) * scale
      scale *= 128
      check(length <= maxObject && scale <= 2 ** 39, 'Git 包内对象过大')
    }
    let base
    if (kind === 6) {
      b = pack.readUInt8(pos++)
      let distance = b & 127
      while (b & 128) {
        b = pack.readUInt8(pos++)
        distance = (distance + 1) * 128 + (b & 127)
        check(distance < offset)
      }
      check(distance > 0)
      base = await unpack(pack, offset - distance, depth + 1)
    } else if (kind === 7) {
      base = await object(pack.toString('hex', pos, pos + 20), depth + 1)
      pos += 20
    }
    const type = base?.type ?? [null, 'commit', 'tree', 'blob', 'tag'][kind]
    check(type)
    spend(length)
    const content = inflateSync(pack.subarray(pos, Math.min(pos + maxObject + 8192, pack.length - 20)),
      { maxOutputLength: Math.max(length, 1) })
    check(content.length === length)
    return { type, data: base ? applyDelta(base.data, content, spend) : content }
  }
  async function packed(id, depth) {
    indexes ??= await loadIndexes()
    for (const entry of indexes) {
      const offset = packOffset(entry.index, id)
      if (offset === null) continue
      if (!entry.pack) {
        entry.pack = await read(git, entry.path, packBytes)
        packBytes -= entry.pack.length
        check(entry.pack.toString('ascii', 0, 4) === 'PACK' && [2, 3].includes(entry.pack.readUInt32BE(4)))
      }
      return unpack(entry.pack, offset, depth)
    }
    throw new HistoryError('找不到本地 Git 对象，可能为浅克隆')
  }
  async function object(id, depth = 0) {
    check(oidPattern.test(id))
    check(depth <= 64 && --reads >= 0 && bytesLeft > 0, 'Git 读取达到上限')
    const raw = await optional(git, 'objects/' + id.slice(0, 2) + '/' + id.slice(2), maxObject + 8192)
    let result
    if (raw) {
      const buffer = inflateSync(raw, { maxOutputLength: maxObject + 64 })
      spend(buffer.length)
      const end = buffer.indexOf(0)
      check(end > 0 && end < 64)
      const [type, length] = buffer.toString('ascii', 0, end).split(' ')
      const data = buffer.subarray(end + 1)
      check(data.length === Number(length) && data.length <= maxObject)
      result = { type, data }
    } else result = await packed(id, depth)
    const hash = createHash('sha1').update(result.type + ' ' + result.data.length + '\0').update(result.data)
    check(hash.digest('hex') === id)
    return result
  }
  return async (id, type) => {
    if (type === 'tree' && id === '4b825dc642cb6eb9a060e54bf8d69288fbee4904') return Buffer.alloc(0)
    const result = await object(id)
    check(result.type === type)
    return result.data
  }
}

export async function openStore(directory) {
  const requested = resolve(directory)
  check(!(await lstat(requested)).isSymbolicLink(), '请选择实际的仓库目录')
  const root = await realpath(requested)
  const git = join(root, '.git')
  const info = await lstat(git).catch(() => null)
  check(info, '当前目录没有本地 Git 仓库')
  check(info.isDirectory() && !info.isSymbolicLink(), '仅支持根目录内含真实 .git 目录的仓库')
  return { root, ...(await resolveHead(git)), read: objectReader(git) }
}
