const join = (values) => [...values].join('、') || '无'
const demand = (s) => s.use.concat(s.spend)
function items(input, label, required = false) {
  const raw = String(input ?? '').trim()
  const out = !raw || raw === '-' ? [] : raw.split(/[,，、\r\n]+/).map((x) => x.trim().normalize('NFC'))
  if (required && !out.length) throw Error(label + '不能为空。')
  if (out.length > 30 || out.some((x) => !x || x === '-' || /[|｜]/.test(x) || x.length > 64))
    throw Error(label + '请用逗号分隔，每项 1 至 64 个字符，每组最多 30 项。')
  if (out.length !== new Set(out).size) throw Error(label + '含重复项，请为不同份的耗材分别命名。')
  return out
}
export function prepare(values) {
  const goal = values.goal.trim()
  if (!goal || goal.length > 2000) throw Error('请将任务写在 2000 个字符内。')
  const initial = items(values.initial, '已有物品')
  const target = items(values.target, '目标', true)
  const remove = items(values.remove, '模拟缺少的物品')
  if (remove.some((x) => !initial.includes(x)))
    throw Error('模拟缺少的物品必须来自已有清单，请核对名称。')
  return {
    context: { initial, target, remove },
    prompt: [
      '请把下面的任务拆成可执行的步骤。有多种做法时，列出共用步骤和各个分支。最多 15 步。',
      '任务为 ' + goal,
      '现有物品为 ' + join(initial),
      '最终必须同时得到 ' + join(target),
      '每步一行，严格写为 S01 | 动作 | 可复用的投入 | 本步消耗 | 新产出',
      '只输出步骤，按推荐顺序排列。编号从 S01 开始且不要重复。每列用英文竖线分隔，列中多件物品用逗号分隔，空列写 - 。',
      '已有物品和目标请完全沿用原名，相同物品始终用同一名称。不要把缺失物品假设为已有。每件耗材只能消耗一次，投入与消耗不要重叠。产出是新的物品或达成的状态。',
    ].join('\n'),
    notes: [
      '每项只表示有或没有。相同名称的产出不会增加份数。',
      '先按回答顺序试跑全部步骤，再从中选择能达成目标的最短路径。不会执行任何操作。',
    ],
  }
}
export function parse(reply) {
  if (reply.length > 40000) throw Error('请缩短回复，每次最多 15 个步骤。')
  const lines = reply
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter((x) => x && !/^```(?:text|txt)?$/i.test(x))
  if (!lines.length || lines.length > 15) throw Error('请粘贴 1 到 15 行步骤。')
  const seen = new Set()
  return lines.map((line, j) => {
    const fields = line.split(/[|｜]/).map((x) => x.trim())
    const [id, action, u, c, p] = fields
    if (fields.length !== 5 || !/^S(?:0[1-9]|[1-9]\d)$/.test(id) || !action || action.length > 500)
      throw Error(
        '第 ' + (j + 1) + ' 行格式有误，请按 S01 | 动作 | 可复用的投入 | 本步消耗 | 新产出 填写。'
      )
    if (seen.has(id)) throw Error('重复编号 ' + id)
    seen.add(id)
    const use = items(u, id + ' 投入'),
      spend = items(c, id + ' 消耗'),
      make = items(p, id + ' 产出')
    if (use.some((x) => spend.includes(x))) throw Error(id + ' 的可复用投入与消耗有重叠，请只写在一列。')
    return { id, action, use, spend, make }
  })
}
// Ignore consumption only for dependency diagnostics. Exact feasibility uses search().
function closure(initial, steps) {
  const possible = new Set(initial)
  let before
  do {
    before = possible.size
    for (const s of steps)
      if (demand(s).every((v) => possible.has(v))) for (const v of s.make) possible.add(v)
  } while (before !== possible.size)
  return possible
}
export function replay(initial, steps) {
  const stock = new Set(initial),
    spent = new Map(),
    possible = closure(initial, steps)
  const producers = new Map()
  for (const s of steps)
    for (const v of s.make) {
      if (!producers.has(v)) producers.set(v, [])
      producers.get(v).push(s.id)
    }
  const rows = [],
    states = []
  for (const s of steps) {
    const missing = demand(s).filter((v) => !stock.has(v))
    const why = missing.map((v) => {
      if (spent.has(v)) return v + ' 已由 ' + spent.get(v) + ' 消耗'
      if (!producers.has(v)) return v + ' 无来源'
      return (
        v + (possible.has(v) ? ' 尚未产出，见 ' : ' 依赖未满足或存在循环，见 ') + join(producers.get(v))
      )
    })
    if (!missing.length) {
      for (const v of s.spend) {
        stock.delete(v)
        spent.set(v, s.id)
      }
      for (const v of s.make) {
        stock.add(v)
        spent.delete(v)
      }
    }
    rows.push([s.id, s.action, why.join('；') || '可执行', missing.length ? '未执行' : join(s.make)])
    states.push(missing.length ? 'warn' : 'ok')
  }
  return { stock, rows, states, blocked: states.filter((x) => x === 'warn').length }
}
// A state includes remaining actions. A consumed object can be produced again,
// so deduplicating by the set of actions alone would be wrong.
export function search(initial, target, steps, limit = 20000) {
  const bits = new Map()
  function mask(names) {
    let m = 0n
    for (const name of names) {
      if (!bits.has(name)) bits.set(name, 1n << BigInt(bits.size))
      m |= bits.get(name)
    }
    return m
  }
  const want = mask(target),
    have = mask(initial)
  const all = steps.map((s, i) => ({
    s,
    flag: 1 << i,
    need: mask(demand(s)),
    loss: mask(s.spend),
    gain: mask(s.make),
  }))
  const queue = [{ stock: have, used: 0, parent: null, step: null }]
  const visited = new Set([have << 16n])
  for (let head = 0; head < queue.length; head++) {
    const current = queue[head]
    if ((current.stock & want) === want) {
      const path = []
      for (let p = current; p.step; p = p.parent) path.unshift(p.step)
      return { path, capped: false }
    }
    for (const op of all) {
      if (current.used & op.flag || (current.stock & op.need) !== op.need) continue
      const stock = (current.stock & ~op.loss) | op.gain
      if ((stock | current.stock) === current.stock) continue
      const used = current.used | op.flag,
        key = (stock << 16n) | BigInt(used)
      if (visited.has(key)) continue
      if (visited.size >= limit) return { path: null, capped: true }
      visited.add(key)
      queue.push({ stock, used, parent: current, step: op.s })
    }
  }
  return { path: null, capped: false }
}
function describe(result) {
  if (result.capped) return '达到搜索上限，尚无结论'
  if (!result.path) return '给定步骤中没有可行路径'
  return result.path.map((s) => s.id).join(' → ') || '已有全部结果'
}
export function evaluate({ initial, target, remove }, reply) {
  const steps = parse(reply)
  const trial = replay(initial, steps)
  const full = search(initial, target, steps)
  const alt = remove.length
    ? search(
        initial.filter((x) => !remove.includes(x)),
        target,
        steps
      )
    : null
  const unmet = target.filter((v) => !trial.stock.has(v))
  const issues = trial.rows
    .filter((_, i) => trial.states[i] !== 'ok')
    .map((row) => row[0] + ' ' + row[2])
  const details = ['现有物品下的最短路径 · ' + describe(full)]
  if (alt) details.push('起初缺少 ' + join(remove) + ' 时 · ' + describe(alt))
  if (unmet.length) details.push('按原顺序试跑后尚缺 ' + join(unmet))
  const status =
    !full.path && !full.capped
      ? 'bad'
      : trial.blocked || unmet.length || full.capped || (alt && !alt.path)
        ? 'warn'
        : 'ok'
  const needed = full.path ? full.path.length + ' 步' : full.capped ? '待确认' : '不可达'
  const lines = ['目标 · ' + join(target), '起点 · ' + join(initial)]
  for (const [title, r] of [
    ['现有物品', full],
    ['起初缺少 ' + join(remove), alt],
  ]) {
    if (!r) continue
    lines.push('', title, describe(r))
    for (const s of r.path || [])
      lines.push(
        '[ ] ' + s.id + ' ' + s.action,
        '    复用 ' + join(s.use) + ' / 消耗 ' + join(s.spend) + ' / 产出 ' + join(s.make)
      )
  }
  const summary = details.join('。') + '。'
  return {
    status,
    title: trial.blocked
      ? '按原顺序有 ' + trial.blocked + ' 步受阻'
      : status === 'ok'
        ? '原顺序可以完成'
        : '目标或缺件方案仍需核对',
    summary,
    metrics: [
      { label: '原始步骤', value: steps.length },
      { label: '受阻步骤', value: trial.blocked },
      { label: '最短路径', value: needed },
    ],
    table: { heads: ['步骤', '动作', '按原顺序检查', '产出'], rows: trial.rows, states: trial.states },
    notes: [
      '试跑遇到缺件会跳过该步。互斥分支也可能受阻，请结合最短路径判断。',
      '只检查写出的投入和产出，不判断动作能否在现实中实现。最多搜索 20,000 个状态，每步最多用一次。',
    ],
    followup:
      status === 'ok'
        ? ''
        : [
            '请修正这份计划，仍按原来的五列格式返回完整步骤。不能新增已有物品，写清依赖，避免重复消耗。',
            summary,
            ...issues,
            '旧计划',
            reply,
          ].join('\n'),
    downloads: [{ name: 'step-supply.txt', mime: 'text/plain;charset=utf-8', data: lines.join('\n') }],
  }
}
