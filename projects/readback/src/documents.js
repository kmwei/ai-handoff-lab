import Papa from 'papaparse'
import { readOffice } from './document-office.js'

const limit = 2_000_000
const min = 45
const targetSize = (n) =>
  Math.min(570, Math.max(64, Math.round(n / Math.max(3, Math.ceil(Math.sqrt(n / 22))))))
const labelRange = (a, b, kind) => '第 ' + a + (b === a ? '' : '–' + b) + ' ' + kind
const breaks = (s) => s.match(/\r\n?|\n/g)?.length || 0

function checkSize(n) {
  if (n > limit) throw new Error('文字超过 200 万字符，请分批抽查。')
}
function result(units, warnings) {
  if (!units.length) warnings.add('未找到可抽查的正文，请检查文档或粘贴可见文字。')
  else if (units.every((u) => u.text.trim().length < min))
    warnings.add('文字较短，建议补充上下文后再抽查。')
  if (units.length > 5000) throw new Error('分段超过 5000 个，请分批抽查。')
  return { units, warnings: [...warnings] }
}

// Return offsets, never reconstructed sentences. A break (including CRLF) stays on
// the left so even a pasted list or Markdown block can be joined back verbatim.
function spans(text) {
  const target = targetSize(text.length)
  const parts = []
  let start = 0
  while (text.length - start >= Math.max(2 * min, target * 1.42)) {
    const end = Math.min(text.length - min, Math.floor(start + 1.65 * target))
    let cut = Math.min(end, start + target)
    let penalty = Infinity
    for (let i = start + min; i <= end; i++) {
      const prev = text[i - 1]
      const next = text[i]
      let cost
      if (prev === '\n' || (prev === '\r' && next !== '\n')) {
        const heading = /^ {0,3}(?:#{1,6}\s|第[一二三四五六七八九十百零〇\d]+[章节篇])/.test(
          text.slice(i, i + 24),
        )
        cost = heading || /\n\r?\n$/.test(text.slice(Math.max(0, i - 3), i)) ? 0 : 0.19
      } else if (/[。！？!?；;]/.test(prev) || (prev === '.' && /\s/.test(next))) cost = 0.54
      else if (/[，,、]/.test(prev)) cost = 0.95
      else if (prev === ' ' || prev === '\t') cost = 1.04
      else continue
      cost += Math.abs(i - start - target) / target
      if (cost < penalty) {
        penalty = cost
        cut = i
      }
    }
    if (/[\uDC00-\uDFFF]/.test(text[cut]) || (text[cut - 1] === '\r' && text[cut] === '\n')) {
      cut += cut === end && cut > start + min ? -1 : 1
    }
    parts.push({ start, end: cut })
    start = cut
  }
  parts.push({ start, end: text.length })
  return parts
}

export function splitText(text) {
  if (typeof text !== 'string') throw new TypeError('请提供一段文字。')
  checkSize(text.length)
  const units = []
  let line = 1
  for (const { start, end } of spans(text)) {
    const part = text.slice(start, end)
    const next = line + breaks(part)
    if (part.trim()) {
      const firstLine = line + breaks(part.slice(0, part.length - part.trimStart().length))
      const lastLine = line + breaks(part.trimEnd())
      units.push({
        label: labelRange(firstLine, lastLine, '行') + ' · 片段 ' + (units.length + 1),
        text: part,
      })
    }
    line = next
  }
  return result(units, new Set())
}

// Keep short rows intact. Only long paragraphs/records are split further.
function groupRows({ prefix, rows, kind }) {
  const units = []
  let group = []
  let size = 0
  let remaining = rows.reduce((n, row) => n + row.text.length + 1, 0)
  const target = targetSize(remaining)
  function flush() {
    if (!group.length) return
    const label = prefix + ' · ' + labelRange(group[0].number, group.at(-1).number, kind)
    const full = group.map((row) => row.text).join('\n')
    if (full.length > target * 1.8) {
      const pieces = spans(full)
      for (const [i, { start, end }] of pieces.entries()) {
        const text = full.slice(start, end)
        if (text.trim()) units.push({ label: label + ' · 片段 ' + (i + 1), text })
      }
    } else units.push({ label, text: full })
    group = []
    size = 0
  }
  for (const row of rows) {
    if (size > min && remaining > min && (size >= target || size + row.text.length > 1.35 * target)) flush()
    group.push(row)
    size += row.text.length + 1
    remaining -= row.text.length + 1
  }
  flush()
  return units
}

function decode(bytes, warnings) {
  const [a, b] = bytes
  let enc = a === 255 && b === 254 ? 'utf-16le' : a === 254 && b === 255 ? 'utf-16be' : 'utf-8'
  if (enc === 'utf-8' && bytes.byteLength % 2 === 0 && bytes.includes(0)) {
    let odd = 0,
      even = 0
    const n = Math.min(4096, bytes.length)
    for (let i = 0; i < n; i += 2) {
      if (bytes[i] === 0) even++
      if (bytes[i + 1] === 0) odd++
    }
    if (Math.max(odd, even) >= n / 8 && Math.min(odd, even) <= n / 100) {
      enc = odd > even ? 'utf-16le' : 'utf-16be'
      warnings.add('按无标记 UTF-16 读取，如有乱码请另存为 UTF-8。')
    }
  }
  let text
  try {
    text = new TextDecoder(enc, { fatal: true }).decode(bytes)
  } catch {
    const error = new Error('文字编码无法识别，请另存为 UTF-8。')
    if (enc !== 'utf-8' || (a === 239 && b === 187 && bytes[2] === 191)) throw error
    try {
      text = new TextDecoder('gb18030', { fatal: true }).decode(bytes)
    } catch {
      throw error
    }
    warnings.add('按 GB18030 中文编码读取，如有乱码请另存为 UTF-8。')
  }
  if (/[\x00-\x08\x0E-\x1F]/.test(text)) throw new Error('包含非文本数据，请选择纯文本或支持的文档。')
  checkSize(text.length)
  return text
}

function table(text, kind, warnings) {
  const rows = []
  let number = 0,
    width = null
  Papa.parse(text, {
    delimiter: kind === 'csv' ? ',' : '\t',
    dynamicTyping: false,
    worker: false,
    step({ data, errors }) {
      if (++number > 50000 || data.length > 2048)
        throw new Error('表格超过 5 万条记录或 2048 列，请分批抽查。')
      if (errors.length) throw new Error('表格第 ' + number + ' 条记录的引号不匹配，请检查分隔符和引号。')
      if (!data.some((x) => x.trim())) return
      width ??= data.length
      if (data.length !== width) warnings.add('部分记录列数不一致，请检查分隔符。')
      rows.push({ number, text: data.join('\t') })
    },
  })
  return [{ prefix: kind.toUpperCase(), kind: '条记录', rows }]
}

export async function readDocument(bytes, filename) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('请提供文件字节。')
  const kind = filename.split('.').pop().toLowerCase()
  const warnings = new Set()
  let blocks
  if (['docx', 'pptx', 'xlsx'].includes(kind)) {
    blocks = readOffice(bytes, kind, warnings)
  } else {
    if (!['txt', 'md', 'markdown', 'csv', 'tsv', 'log', 'json', 'srt'].includes(kind)) {
      throw new Error('暂不支持此格式。可另存为 TXT、Markdown、CSV、TSV、DOCX、PPTX 或 XLSX。')
    }
    if (bytes.length > 8_000_000) throw new Error('文本文件过大，请分批抽查。')
    const text = decode(bytes, warnings)
    if (kind !== 'csv' && kind !== 'tsv') {
      const report = splitText(text)
      return { units: report.units, warnings: [...warnings, ...report.warnings] }
    }
    blocks = table(text, kind, warnings)
  }
  const units = blocks.flatMap((block) => (block.rows ? groupRows(block) : [block]))
  return result(units, warnings)
}
