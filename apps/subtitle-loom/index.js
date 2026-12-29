import Papa from 'papaparse'
import { check, fill, merge, prepareSource, promptsFor, repair } from './core.js'

const source = `1
00:00:01,000 --> 00:00:03,300
Welcome to Beacon.

2
00:00:03,400 --> 00:00:04,400
Lights on!

3
00:00:04,500 --> 00:00:07,300
Take the stairs.
Follow the blue line.

4
00:00:07,400 --> 00:00:09,700
Welcome to Beacon.

5
00:00:09,800 --> 00:00:11,700
Meet me at the door.

6
00:00:12,000 --> 00:00:13,900
<i>See you tomorrow.</i>
`
const task = '译为简体中文，口语自然、简短，保留人物称呼。'
const example = { source, task, terms: 'Beacon = 灯塔站', batch: '3', overlap: '1', cps: '12' }

async function prepare(values) {
  let raw = values.source || ''
  const files = Array.from(values.files || [])
  if (files.length) {
    if (files.length !== 1) throw new Error('一次处理一个字幕文件。')
    if (raw.trim() && raw.trim() !== source.trim())
      throw new Error('上传和粘贴请选择一种，请先清空另一项。')
    if (files[0].size > 2_000_000) throw new Error('文件超过 2 MB，请先分段。')
    try {
      raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
        await files[0].arrayBuffer()
      )
    } catch {
      throw new Error('请把字幕另存为 UTF-8 编码。')
    }
  }
  const context = prepareSource(raw, values)
  const prompts = promptsFor(context)
  const table = {
    heads: ['批次', '目标范围', '前后参考', '涉及术语'],
    rows: context.groups.map(({ current, before, after }, i) => [
      i + 1,
      current[0].id + ' 至 ' + current.at(-1).id,
      '前 ' + before.length + ' 条 · 后 ' + after.length + ' 条',
      [...new Set(current.flatMap((c) => c.terms.map(([name]) => name)))].join('、') || '—',
    ]),
  }
  const warnings = context.doc.cues.filter((c) => c.warnings.length)
  const notes = [
    (context.doc.vtt ? 'WebVTT' : 'SRT') +
      ' 共 ' +
      context.doc.cues.length +
      ' 条。请逐批提问，再把全部答复按批次合贴。不要在各批之间加标题。',
    '每行只回 L 编号 | 译文，保留 ↵ 和标签。R 开头只供参考。时码和原始序号留在本机。',
    '术语按字面匹配，超速及译法差异请结合画面确认。结构检查通过后可导出。',
  ]
  if (warnings.length)
    notes.unshift('原字幕存在 ' + warnings.length + ' 处时间重叠或逆序，导出时会原样保留。')
  if (files.length && values.source?.trim())
    notes.unshift('已使用上传的字幕文件，忽略粘贴框内的默认示例。')
  return { context, prompts, notes, table }
}

function demo(context) {
  const { cues } = context.doc
  if (cues.length !== 6 || cues[0].source !== 'Welcome to Beacon.') {
    return cues
      .slice(1)
      .map((c) => c.id + ' | ' + c.source)
      .join('\n')
  }
  return [
    cues[1].id + ' | 现在就让我们一起把所有的灯都打开吧！',
    cues[0].id + ' | 欢迎来到灯塔站。',
    cues[2].id + ' | 走楼梯。 ↵ 跟着蓝线走。',
    cues[3].ref + ' | 这是误答的只读上下文。',
    cues[3].id + ' | 欢迎来到信标站。',
    cues[4].id + ' | 门口见。',
    cues[4].id + ' | 大门见。',
  ].join('\n')
}

function evaluate(context, reply) {
  const report = check(context, reply)
  const { rows, retry, extras, terms, overspeed, blockers, order } = report
  const table = {
    heads: ['批次 · 编号', '原时间与字幕', '答复', '诊断'],
    rows: rows.map((r) => [
      r.cue.batch + ' · ' + r.cue.id,
      r.cue.time + '\n' + r.cue.source,
      r.blocked && r.text ? '未采用 · ' + r.text : r.text || '—',
      [...r.fixes, ...r.diagnostics].join('\n') || '已归位 · ' + r.speed.toFixed(1) + ' 字/秒',
    ]),
    states: rows.map((r) =>
      r.blocked ? 'bad' : r.fixes.length || r.diagnostics.length ? 'warn' : 'ok'
    ),
  }
  for (const extra of extras) {
    table.rows.push(['回复第 ' + extra.line + ' 行', '—', extra.raw.slice(0, 150), extra.reason])
    table.states.push('warn')
  }
  const csv = Papa.unparse([table.heads, ...table.rows], { escapeFormulae: /^(?:\s*[=+\-@]|\t|\r)/ })
  const downloads = [
    { name: 'subtitle-loom-review.csv', mime: 'text/csv;charset=utf-8', data: '\ufeff' + csv },
  ]
  if (!blockers) {
    downloads.unshift({
      name: context.doc.vtt ? 'subtitle-loom.vtt' : 'subtitle-loom.srt',
      mime: context.doc.vtt ? 'text/vtt;charset=utf-8' : 'application/x-subrip;charset=utf-8',
      data: fill(context, report),
    })
  }
  const warn = table.states.some((s) => s === 'warn')
  const notes = [
    '核对清单包含原文和译文。阅读速度按去标签、合并空白后的字符数估算，不衡量翻译是否准确。',
  ]
  if (blockers) notes.unshift('已暂停字幕下载。请补齐漏答和冲突，保留原换行与格式标签后再次核对。')
  else if (warn) notes.unshift('结构完整，已按编号还原原始时间。导出前请检查疑似超速、术语或错序提示。')
  if (extras.length) notes.push('只读上下文、未知编号和格式异常行均未写入字幕。请从原回复中清除这些行。')
  if (retry.size)
    notes.push('补答可以只交一部分，仅问题编号可以被覆盖。若两种译法都合适，可以保留差异。')
  return {
    title: blockers
      ? blockers + ' 条字幕还不能回填'
      : warn
        ? '已归位，仍有提示待复核'
        : '全部字幕已按原时间归位',
    summary:
      '共 ' +
      rows.length +
      ' 条，待修或复核 ' +
      retry.size +
      ' 条，错序 ' +
      order +
      ' 条，隔离回复 ' +
      extras.length +
      ' 行。',
    status: blockers ? 'bad' : warn ? 'warn' : 'ok',
    metrics: [
      { label: '可回填', value: rows.length - blockers },
      { label: '结构问题', value: blockers },
      { label: '译法待核', value: terms },
      { label: '阅读超速', value: overspeed },
    ],
    table,
    notes,
    followup: repair(context, report),
    downloads,
  }
}

export default {
  id: 'subtitle-loom',
  name: '字幕合缝',
  en: 'Subtitle Loom',
  tagline: '分批交给 AI 翻译，查出漏句、译名不一和超速',
  description: '时码留在本机，给每批字幕加上只读上下文。贴回译文，针对问题行补问，再按原时间导出。',
  fields: [
    {
      key: 'files',
      type: 'files',
      label: '字幕文件',
      accept: '.srt,.vtt',
      multiple: false,
      hint: '上传一个 UTF-8 文件，或在下面粘贴原文，二选一。',
    },
    {
      key: 'source',
      type: 'textarea',
      label: '或粘贴完整的 SRT / WebVTT',
      rows: 6,
      placeholder: source.slice(0, 100),
    },
    { key: 'task', type: 'text', label: '目标语言与改写要求', default: task, required: true },
    {
      key: 'terms',
      type: 'textarea',
      label: '统一术语（可选）',
      rows: 3,
      placeholder: 'Beacon = 灯塔站',
      hint: '每行一个「原词 = 指定译法」，区分大小写。',
    },
    { key: 'batch', type: 'number', label: '每批条数', min: 2, max: 100, step: 1, default: '30' },
    { key: 'overlap', type: 'number', label: '前后各参考几条', min: 0, max: 6, step: 1, default: '2' },
    { key: 'cps', type: 'number', label: '每秒最多读几个字', min: 2, max: 60, step: 1, default: '14' },
  ],
  example,
  prepare,
  demo,
  evaluate,
  merge,
}
