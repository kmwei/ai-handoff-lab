// Retain signs, digits, operators, word boundaries and case. In particular, do not
// strip punctuation globally: 2.5, 25, -25 and 25% are different observations.
const punctuation = {
  '，': ',',
  '。': '.',
  '：': ':',
  '；': ';',
  '！': '!',
  '？': '?',
  '“': '"',
  '”': '"',
  '‘': "'",
  '’': "'",
  '（': '(',
  '）': ')',
}

export function canonical(text) {
  return text
    .replace(/[，。：；！？“”‘’（）]/gu, (ch) => punctuation[ch])
    .replace(/[\u200b\ufeff]/gu, '')
    .trim()
    .replace(/\s+/gu, ' ')
    .replace(/(?<![\p{Script=Latin}\p{N}]) | (?![\p{Script=Latin}\p{N}])/gu, '')
    .replace(/(?<=\p{N}) (?=\p{Script=Latin})|(?<=\p{Script=Latin}) (?=\p{N})/gu, '')
}

function unbox(text) {
  let value = text.trim()
  for (let round = 0; round < 4; round++) {
    const inner = value
      .replace(/^(\x60{1,3}|\*{2}|_{2})(.+)\1$/u, '$2')
      .replace(/^(?:"(.*)"|“(.*)”|‘(.*)’|'(.*)'|「(.*)」|『(.*)』)$/u, '$1$2$3$4$5$6')
      .trim()
    if (value === inner) break
    value = inner
  }
  return value
}

function plainText(text) {
  return canonical(
    unbox(text.replace(/([”"’'」』\x60*])[。.，,！!;；]$/u, '$1')).replace(
      /(\*\*|__|\x60)([^\x60*_\r\n]+?)\1/gu,
      '$2',
    ),
  )
}

function noStop(text) {
  // Allow a final sentence stop to be supplied or omitted, never a sign or unit.
  return text.replace(/[.,!;]$/u, '')
}

function evidence(probe, old) {
  const target = old ? probe.previous : probe.expected
  const excerpt = old ? probe.previousExcerpt : probe.excerpt
  const tail = old ? probe.previousTail : probe.tail
  if (!target) return null
  const key = noStop(plainText(target))
  let context = ''
  if (excerpt) {
    const base = probe.anchor ? excerpt.indexOf(probe.anchor) : -1
    const start = excerpt.indexOf(target, base < 0 ? 0 : base + probe.anchor.length)
    if (start >= 0) context = canonical(excerpt.slice(start) + (tail ? '\n' + tail : ''))
  }
  return key ? { key, context } : null
}

function matches(actual, evidence) {
  if (!evidence) return false
  const { key, context } = evidence
  return actual === key || (actual.startsWith(key) && context.startsWith(actual))
}

function judge(probe, answers) {
  if (!answers.length) return ['miss', '没有收到这一题的回答。']
  if (answers.length > 1) return ['ambiguous', '同一题出现多次，请只保留一条答案。']
  const value = answers[0]
  if (value == null) return ['ambiguous', '无法辨认答案字段。']
  const clean = unbox(value)
  if (probe.mode === 'code') {
    if (/^[A-Z0-9]{6}$/u.test(clean) && clean === probe.expected) return ['hit', '六位验证码逐字符一致。']
    if (!clean || /^[?？]$/u.test(clean)) return ['miss', '未提供验证码。']
    if (/[A-Z0-9]{6}[^A-Z0-9]+[A-Z0-9]{6}/u.test(clean)) return ['ambiguous', '同时出现多个验证码。']
    return ['mismatch', '验证码需要完整的六位大写字母或数字。']
  }
  const current = evidence(probe, false)
  const old = evidence(probe, true)
  const actual = noStop(plainText(value))
  const hit = matches(actual, current)
  const stale = matches(actual, old)
  if (hit && stale) return ['ambiguous', '所抄片段无法区分两个版本。']
  if (hit) return ['hit', '与当前原文相符。']
  if (stale) return ['old', '与旧版原文相符。']
  if (
    !actual ||
    /^(?:[?？]+|找不到|未找到|不知道|不确定|无法定位|无答案|n\/a|not found|unknown)$/iu.test(clean)
  ) {
    return ['miss', '没有提供可核对的原文。']
  }
  if (current?.key.startsWith(actual) || old?.key.startsWith(actual)) {
    return ['ambiguous', '回答截断，缺少足以核对的原文。']
  }
  if (
    (old && current && actual.includes(old.key) && actual.includes(current.key)) ||
    (current && actual.indexOf(current.key) !== actual.lastIndexOf(current.key)) ||
    /(?:\s|[，,。；;])(?:[QqＱ]\s*\d+\s*[:：|｜]|或者|或是|也可能是|也可能为|or\s)/iu.test(value)
  ) {
    return ['ambiguous', '回答含多个候选片段或题号。']
  }
  return ['mismatch', '没有逐字对应当前原文，请核对数字、单位或多写的内容。']
}

function question(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return ''
  const match = /^(?:[qQＱｑ]|问题|第|题)?\s*0*(\d{1,4})\s*题?$/u.exec(String(value).trim())
  return match ? 'Q' + match[1].padStart(2, '0') : ''
}

// Accept the requested one-line format and common presentation wrappers. Avoid
// finding unlabelled answers by position: a skipped row would shift every grade.
function readLine(line) {
  const table = /^\s*\|/u.test(line)
  const item = line.replace(
    /^\s*(?:>\s*)?(?:\|\s*)?(?:[-*•+]\s+|\d+[.)、]\s+(?=[*_~\x60\[(【]*[QqＱｑ问第题]))?/u,
    '',
  )
  const text = item.replace(/^[*_~\x60]+/u, '')
  if (/^\d+(?:[.:]\d|\s+[^|｜:：])/u.test(text)) return null
  const match =
    /^[\[【(（"']?((?:[QqＱｑ]|问题|第|题)\s*\d{1,4}\s*题?|\d{1,4})[\]】)）"']?[*_\x60]*\s*(?:[|｜:：、.)）]|\s)\s*(.*)$/u.exec(
      text,
    )
  if (!match) return null
  let answer = match[2].trim()
  if (table) answer = answer.replace(/\|\s*$/u, '').trim()
  if (/^(?:\*{2}|_{2}|\x60)/u.test(item) && /^(?:\*{2}|_{2}|\x60)\s/u.test(answer)) {
    answer = answer.replace(/^(?:\*{2}|_{2}|\x60)\s+/u, '')
  }
  return [question(match[1]), answer]
}

function readJSON(text, record, extra) {
  if (!/^[{[]/u.test(text)) return false
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    return false
  }
  const entries = Array.isArray(parsed) ? parsed : (parsed?.answers ?? parsed)
  const stack = []
  let ambiguous = false
  // JSON.parse silently keeps the last duplicate value. Scan string tokens,
  // respecting escaped quotes and object scope, before trusting that result.
  for (const match of text.matchAll(/("(?:\\.|[^"\\])*"|[{}])(\s*:)?/gu)) {
    if (match[1] === '{') {
      stack.push(new Set())
      continue
    }
    if (match[1] === '}') {
      stack.pop()
      continue
    }
    if (!match[2]) continue
    const key = JSON.parse(match[1])
    const keys = stack.at(-1)
    if (keys?.has(key)) {
      const id = question(key)
      if (id) record(id, null)
      else ambiguous = true
    }
    keys?.add(key)
  }
  if (ambiguous) extra('JSON 包含重复字段，无法确认哪个值有效。')
  for (const item of Array.isArray(entries) ? entries : [entries]) {
    if (!item || typeof item !== 'object') {
      extra('无法识别的 JSON 答案。')
      continue
    }
    if (item.id != null || item.question != null) {
      const id = question(item.id ?? item.question)
      const fields = ['answer', 'actual', 'text', 'value', 'response'].filter((key) => key in item)
      if (ambiguous || fields.length !== 1 || (item.id != null && item.question != null)) record(id, null)
      else record(id, item[fields[0]])
    } else {
      for (const [key, value] of Object.entries(item)) {
        const id = question(key)
        if (id) record(id, ambiguous ? null : value)
        else extra('忽略未识别的 JSON 字段 ' + key.slice(0, 40))
      }
    }
  }
  return true
}

export function grade(probes, reply) {
  const extras = []
  const extra = (value) => {
    if (extras.length < 32) extras.push(value)
  }
  const known = new Map(probes.map((probe) => [probe.id, []]))
  const byID = new Map(probes.map((probe) => [probe.id, probe]))
  let last
  function record(id, value) {
    last = byID.get(id)
    if (!known.has(id)) {
      extra(id ? '收到未提问的题号 ' + id : '无法识别题号。')
      return
    }
    const list = known.get(id)
    if (list.length < 3) list.push(typeof value === 'string' ? value.trim() : null)
  }
  const text = String(reply ?? '')
    .trim()
    .replace(/^\x60{3}(?:[a-z]+)?\s*\n([\s\S]*?)\n\x60{3}$/iu, '$1')
    .trim()
  if (!readJSON(text, record, extra)) {
    for (const line of text.split(/\r\n?|[\n\u2028\u2029]/u)) {
      const value = line.trim()
      if (!value || /^(?:\x60{3}\w*|[|:\s-]+)$/u.test(value)) continue
      const pair = readLine(value)
      if (
        last &&
        (!pair || /^\d+:\d+/u.test(value)) &&
        (value.includes(last.expected) ||
          (last.previous && value.includes(last.previous)) ||
          (last.mode === 'code' && /^[A-Za-z0-9]{6}$/u.test(unbox(value))) ||
          /^(?:or\b|或|也可能|旧版|新版)/iu.test(value))
      ) {
        record(last.id, value)
        continue
      }
      if (pair) record(...pair)
      else if (!readJSON(value, record, extra)) extra('未识别行 ' + value.slice(0, 80))
    }
  }
  const rows = probes.map((probe) => {
    const list = known.get(probe.id)
    const [status, reason] = judge(probe, list)
    return { ...probe, actual: list.filter((value) => value != null).join(' / '), status, reason }
  })
  return { rows, extras }
}
