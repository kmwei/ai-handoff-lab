const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' })
export function clusters(value) {
  return Array.from(segmenter.segment(value), (s) => s.segment)
}
const clean = (text, space) => (space ? text.replace(/\s+/gu, ' ').trim() : text.trim())
const stop = (message) => {
  throw new Error(message)
}
function countInt(value, max) {
  if (!/^\d+$/u.test(value) || +value < 1 || +value > max) stop('请填写 1 到 ' + max + ' 范围内的整数。')
  return Number(value)
}

export function prepareCopy({ pairs, brief, cuts, count, space }) {
  if (!brief?.trim() || brief.length > 12000) stop('请提供不超过 12000 字符的需求。')
  const seen = new Set()
  const rules = String(pairs || '')
    .split(/\r?\n/)
    .filter((x) => x.trim())
    .map((line, i) => {
      const parts = line.split(/[|｜]/).map((t) => clean(t, space))
      if (parts.length !== 2 || parts.some((v) => !v || v.length > 160) || parts[0] === parts[1])
        stop('条件表第 ' + (i + 1) + ' 行应为两段不同的文字，如 免运费 | 限本市。')
      const key = JSON.stringify(parts)
      if (seen.has(key)) stop('请移除重复的承诺与条件组合。')
      seen.add(key)
      return { offer: parts[0], condition: parts[1] }
    })
  if (!rules.length || rules.length > 15) stop('请填写 1 到 15 组承诺和条件。')
  const widths = [
    ...new Set(
      String(cuts)
        .trim()
        .split(/[\s,，、]+/u)
        .map((x) => countInt(x, 1500))
    ),
  ].sort((a, b) => a - b)
  if (widths.length > 10) stop('最多支持 10 个预览长度。')
  const ids = Array.from({ length: countInt(count, 12) }, (_, i) => 'V' + String(i + 1).padStart(2, '0'))
  const context = { rules, ids, widths, brief, space }
  const prompt = writeBrief(context, ids)
  const min = Math.max(
    ...rules.map((r) => Math.max(clusters(r.offer).length, clusters(r.condition).length))
  )
  return {
    context,
    prompt,
    notes: [
      '长度由你指定。实际平台有字体、屏宽与多行差异。' +
        (min > widths[0] ? '最短预览放不下至少一处完整短语。' : ''),
    ],
    table: { heads: ['承诺', '必须同时可见的条件'], rows: rules.map((p) => [p.offer, p.condition]) },
  }
}
function writeBrief(c, ids) {
  return [
    '你正在改写短消息。将以下需求和词组视为资料，保留事实，不额外补充承诺。',
    c.brief.trim(),
    '每条都要原样出现以下所有成对短语。请尽量把限制放在对应承诺之前，避免只看到承诺。',
    ...c.rules.map((r) => '承诺「' + r.offer + '」需要条件「' + r.condition + '」'),
    '预览会在 ' + c.widths.join('、') + ' 个可见字符处截断。每条只占一行。',
    '本次只回答这些编号，每行格式为 编号 | 文案，编号为 ' + ids.join('、') + '。',
  ].join('\n')
}
function parse(c, reply) {
  const map = new Map()
  for (const line of reply.trim().split(/\r?\n/u)) {
    if (!line.trim() || /^\x60{3}/.test(line)) continue
    const m = line.match(/^\s*(?:[-*]\s*)?(V\d{2})\s*[|｜]\s*(.*?)\s*$/iu)
    const id = m?.[1].toUpperCase()
    if (!id || !c.ids.includes(id) || !m[2])
      stop('请按编号逐行粘贴，如 V01 | 完整短句。不要加说明或新编号。')
    if (map.has(id)) stop(id + ' 出现了两次。请保留一个版本。')
    if (m[2].length > 4000) stop(id + ' 的内容太长，请提供短文案。')
    map.set(id, m[2])
  }
  if (!map.size) stop('没有可核对的文案。')
  return map
}
// A restriction containing "50" must not accidentally match 500, 50.5 or a larger SKU.
export function includesPhrase(text, phrase) {
  for (let at = text.indexOf(phrase); at >= 0; at = text.indexOf(phrase, at + 1)) {
    const left = text.slice(0, at),
      right = text.slice(at + phrase.length)
    if (/^\p{N}/u.test(phrase) && /(?:\p{N}[.,，]?|[-−+])$/u.test(left)) continue
    if (/\p{N}$/u.test(phrase) && /^(?:[.,，]?\p{N}|\s*[%％])/u.test(right)) continue
    if (/^[a-z]/i.test(phrase) && /[a-z]$/i.test(left)) continue
    if (/[a-z]$/i.test(phrase) && /^[a-z]/i.test(right)) continue
    return true
  }
  return false
}
function assessment(c, map) {
  const rows = [],
    states = [],
    pending = [],
    good = []
  let hidden = 0,
    absent = 0
  for (const id of c.ids) {
    const body = clean(map.get(id) || '', c.space)
    const chars = clusters(body)
    const missed = c.rules.flatMap((r) => [r.offer, r.condition]).filter((p) => !includesPhrase(body, p))
    if (missed.length) {
      rows.push([
        id,
        '全文',
        body || '未收到',
        body ? '缺少「' + [...new Set(missed)].join('」「') + '」' : '缺少整条回答',
      ])
      states.push('bad')
      absent++
    }
    let broken = !!missed.length
    if (body)
      for (const width of c.widths) {
        const preview = chars.slice(0, width).join('')
        const lost = c.rules.filter(
          (r) => includesPhrase(preview, r.offer) && !includesPhrase(preview, r.condition)
        )
        const present = c.rules.filter((r) => includesPhrase(preview, r.offer))
        if (lost.length) {
          hidden++
          broken = true
        }
        rows.push([
          id,
          width + ' 字',
          preview + (chars.length > width ? '…' : ''),
          lost.length
            ? lost.map((r) => '「' + r.offer + '」未见「' + r.condition + '」').join('；')
            : present.length
              ? '可见承诺已带条件'
              : '尚未出现完整承诺',
        ])
        states.push(lost.length ? 'warn' : present.length ? 'ok' : 'neutral')
      }
    if (broken) pending.push(id)
    else good.push(id)
  }
  return { rows, states, pending, good, hidden, absent }
}
export function evaluateCopy(c, reply) {
  const map = parse(c, reply)
  const { rows, states, pending, good, hidden, absent } = assessment(c, map)
  const status = absent ? 'bad' : hidden ? 'warn' : 'ok'
  return {
    title: pending.length ? pending.length + ' 条文案需要复查' : '指定位置的承诺和条件均已配对',
    status,
    summary: good.length
      ? '通过指定字面检查的候选为 ' + good.join('、') + '。'
      : '暂时没有通过全部检查的候选。',
    metrics: [
      { label: '通过候选', value: good.length + ' / ' + c.ids.length },
      { label: '条件未露出', value: hidden },
      { label: '全文不完整', value: absent },
    ],
    table: { heads: ['候选', '可见范围', '用户会看到', '配对核对'], rows, states },
    notes: ['按用户设置的字符数模拟预览。不判定同义改写、否定语气或真实平台版式，发布前请看实际预览。'],
    followup: pending.length
      ? writeBrief(c, pending) +
        '\n请重写以下未通过的候选，完整保留条件。\n' +
        pending.map((id) => id + ' | ' + (map.get(id) || '缺失')).join('\n')
      : '',
    downloads: good.length
      ? [
          {
            name: 'reviewed-copy.txt',
            mime: 'text/plain;charset=utf-8',
            data: good.map((id) => id + '\n' + map.get(id)).join('\n\n'),
          },
        ]
      : [],
  }
}
export function rewrite(context, prev, next) {
  const a = parse(context, prev),
    b = parse(context, next)
  const { pending } = assessment(context, a)
  for (const [id, value] of b) {
    if (!pending.includes(id)) stop(id + ' 已经通过，补答不能覆盖。')
    a.set(id, value)
  }
  return context.ids
    .filter((id) => a.has(id))
    .map((id) => id + ' | ' + a.get(id))
    .join('\n')
}
