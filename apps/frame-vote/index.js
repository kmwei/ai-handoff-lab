import { assess, checkFiles, imageType, merge, plan, prompt, resultFiles } from './core.js'

const rule = '适合作为旅行文章封面，主体醒目，留有清晰的标题空间。'
const example = { rule, capacity: '4', repeat: true }

function surface(w, h) {
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx) throw new Error('当前浏览器无法绘制联络表，请换用新版浏览器。')
  return ctx
}

function encode(ctx, type) {
  return new Promise((resolve, reject) =>
    ctx.canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob)
        else reject(new Error('无法生成联络表，请减少每页张数。'))
      },
      type,
      0.93
    )
  )
}

// Synthetic fixtures: flat travel posters, each with its own composition.
// They contain no external images, metadata, labels or user-supplied content.
async function sampleFiles() {
  const palettes = [
    ['#ffdfad', '#ff6737', '#275160', '#f19952'],
    ['#d9ecff', '#fff5ac', '#24487d', '#93bdc4'],
    ['#562d73', '#ff9a81', '#221e44', '#ae5f83'],
    ['#fff2df', '#eb5940', '#c43138', '#ffba3e'],
    ['#c2ead6', '#ffe995', '#154d3b', '#70bb86'],
    ['#e7e1fd', '#fcfeff', '#40398a', '#9691cf'],
    ['#faf4c2', '#ff5832', '#175570', '#4cb4bc'],
  ]
  const list = []
  for (const [i, [sky, sun, dark, light]] of palettes.entries()) {
    const portrait = i % 3 === 1
    const g = surface(portrait ? 520 : 780, portrait ? 780 : 520)
    const { width: w, height: h } = g.canvas
    g.fillStyle = sky
    g.fillRect(0, 0, w, h)
    const cx = w * [0.7, 0.4, 0.5, 0.3, 0.65, 0.6, 0.3][i],
      cy = h * (0.25 + 0.08 * (i % 4))
    g.fillStyle = sun
    g.beginPath()
    g.arc(cx, cy, [85, 132, 165, 82, 78, 100, 155][i], 0, 2 * Math.PI)
    g.fill()
    for (const [layer, color] of [light, dark].entries()) {
      g.fillStyle = color
      g.beginPath()
      g.moveTo(0, h)
      const n = 4 + (i % 3) + layer
      for (let k = 0; k <= n; k++) {
        g.lineTo((w * k) / n, h * (0.52 + layer * 0.14 - 0.19 * Math.sin(k * 2.7 + i + layer)))
      }
      g.lineTo(w, h)
      g.fill()
    }
    g.fillStyle = sky
    g.fillRect(0, h * 0.79, w, h * 0.21)
    for (let j = 0; j < 8; j++) {
      g.fillStyle = j % 2 ? light : sun
      g.fillRect(cx - 60 + Math.sin(j * 6 + i) * 28, h * (0.8 + 0.024 * j), 140 - j * 11, 5)
    }
    const blob = await encode(g, 'image/png')
    list.push(new File([blob], '示例风景-' + (i + 1) + '.png', { type: 'image/png' }))
  }
  return list
}

async function thumbnail(blob) {
  let bitmap
  try {
    bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' })
    if (bitmap.width * bitmap.height > 36_000_000 || Math.max(bitmap.width, bitmap.height) > 16000) {
      throw new Error('超过 3600 万像素或最长边超过 16000 像素，请先缩小。')
    }
    const zoom = Math.min(560 / bitmap.width, 388 / bitmap.height)
    const g = surface(
      Math.max(1, Math.round(bitmap.width * zoom)),
      Math.max(1, Math.round(bitmap.height * zoom))
    )
    g.fillStyle = '#fff'
    g.fillRect(0, 0, g.canvas.width, g.canvas.height)
    g.imageSmoothingQuality = 'high'
    g.drawImage(bitmap, 0, 0, g.canvas.width, g.canvas.height)
    return g.canvas
  } finally {
    bitmap?.close()
  }
}

async function contact(tiles, entries, capacity) {
  const cols = capacity === 4 ? 2 : 3
  const g = surface(cols * 588 + 24, Math.ceil(entries.length / cols) * 456 + 24)
  g.fillStyle = '#16212c'
  g.fillRect(0, 0, g.canvas.width, g.canvas.height)
  for (const [i, entry] of entries.entries()) {
    const x = (i % cols) * 588 + 24,
      y = Math.floor(i / cols) * 456 + 24
    g.fillStyle = '#263645'
    g.fillRect(x, y, 564, 434)
    const tile = tiles[entry.index]
    g.drawImage(tile, x + Math.floor((564 - tile.width) / 2), y + Math.floor((390 - tile.height) / 2))
    g.fillStyle = '#f6f9fc'
    g.font = 'bold 30px monospace'
    g.textAlign = 'center'
    g.fillText(entry.id, x + 282, y + 423)
  }
  const blob = await encode(g, 'image/jpeg')
  g.canvas.width = g.canvas.height = 0
  return { name: entries[0].name, data: blob, mime: 'image/jpeg' }
}

async function prepare(values) {
  const demo = !values.files?.length
  const originals = demo ? await sampleFiles() : Array.from(values.files)
  const criterion = values.rule?.trim()
  if (!criterion || criterion.length > 800) throw new Error('请输入 1 至 800 字选片标准。')
  checkFiles(originals)
  const capacity = Number(values.capacity ?? 6)
  const repeat = values.repeat ?? true
  const entries = plan(originals.length, capacity, repeat)
  const tiles = [],
    files = []
  for (const [i, blob] of originals.entries()) {
    try {
      const ext = await imageType(blob)
      tiles.push(await thumbnail(blob))
      files.push({ name: blob.name, blob, ext })
    } catch (e) {
      throw new Error(
        '第 ' +
          (i + 1) +
          ' 张图片无法处理。' +
          (e instanceof DOMException ? '请检查图片是否完整或转为 JPEG。' : e.message)
      )
    }
  }
  const downloads = [],
    prompts = []
  for (const round of repeat ? ['A', 'B'] : ['A']) {
    const group = entries.filter((e) => e.round === round)
    const names = [...new Set(group.map((e) => e.name))]
    for (const name of names)
      downloads.push(
        await contact(
          tiles,
          group.filter((e) => e.name === name),
          capacity
        )
      )
    prompts.push({
      label: round + ' 组 · 配 ' + names.length + ' 张联络表',
      text: prompt(group, criterion),
    })
  }
  tiles.forEach((c) => {
    c.width = c.height = 0
  })
  const notes = []
  if (demo) notes.push('示例模式 · 未选择图片，当前 7 张为程序绘制的风景卡。')
  if (repeat)
    notes.push('A、B 两组请分别发给两个新对话。每组只发送对应的 JPG 和提问，最后把两份回答按行合贴。')
  else notes.push('将全部 JPG 和提问一起发送，逐行贴回选片结果。')
  notes.push('联络表不写入原图名和原图元数据。图片中的人脸、文字、位置线索仍可见。请先检查再分享。')
  return {
    context: { files, entries, rule: criterion, demo },
    prompts,
    notes,
    downloads,
    table: {
      heads: ['联络表', '本页编号'],
      rows: downloads.map((d) => [
        d.name,
        entries
          .filter((e) => e.name === d.name)
          .map((e) => e.id)
          .join('　'),
      ]),
    },
  }
}

function demo(context) {
  const lines = []
  const { entries } = context
  for (const entry of entries) {
    if (entry.index === entries[1].index && entry.round === entries.at(-1).round) continue
    const flip = entry.index === entries[0].index && entry.round === 'B'
    const keep = (entry.index % 2 === 0) !== flip
    const line = entry.id + (keep ? ' | 留 | 构图简洁，上方可以排字' : ' | 弃 | 标题和主体会挤在一起')
    lines.push(line)
    if (entry === entries[2]) lines.push(line)
  }
  return lines.join('\n')
}

async function evaluate(context, reply) {
  const report = assess(context, reply)
  const { picks, rows, extra, flips, missing, retry } = report
  const pending = rows.filter((r) => r.result === '复核').length
  const questions = context.entries.filter((e) => retry.has(e.id))
  const sections = ['A', 'B']
    .map((round) => questions.filter((e) => e.round === round))
    .filter((group) => group.length)
  const notes = [
    '只打包已明确入选且没有冲突的原图。ZIP 保留原始字节和可能存在的 GPS、设备等元数据，清单包含原文件名，请勿直接公开。',
    '换位前后结论相反仅表示回答不稳定，缩略图、位置和模型波动都可能影响判断。',
  ]
  if (extra.length) notes.push('未匹配的回答已隔离。可在原回复中删除未知编号或说明文字后重新核对。')
  if (sections.length > 1) notes.push('追问仍请分开交给 A、B 两个会话，避免在同一对话里透露复核关系。')
  if (context.demo) notes.unshift('当前为合成风景卡示例，ZIP 中也只有示例卡。')
  return {
    title: pending
      ? '有 ' + pending + ' 张图需要复核'
      : extra.length
        ? '有未匹配的回复'
        : '所有原图都有明确结论',
    status: pending || extra.length ? 'warn' : 'ok',
    summary:
      '共 ' +
      rows.length +
      ' 张原图，入选 ' +
      picks.length +
      ' 张，淘汰 ' +
      (rows.length - picks.length - pending) +
      ' 张。' +
      (missing ? '漏答 ' + missing + ' 个编号。' : ''),
    metrics: [
      { label: '入选', value: picks.length },
      { label: '待复核', value: pending },
      { label: '换位反转', value: flips },
      { label: '未匹配行', value: extra.length },
    ],
    table: {
      heads: ['原文件名', '结果', '回执', '问题或理由'],
      rows: [
        ...rows.map((r) => [
          r.file.name,
          r.result,
          r.calls,
          [r.problem, r.reason].filter(Boolean).join('\n'),
        ]),
        ...extra.map((x) => ['回复第 ' + x.line + ' 行', '已隔离', x.detail, x.value]),
      ],
      states: [
        ...rows.map((r) => (r.result === '入选' ? 'ok' : r.result === '复核' ? 'warn' : 'neutral')),
        ...extra.map(() => 'bad'),
      ],
    },
    notes,
    followup: sections
      .map(
        (group) =>
          '【' +
          group[0].round +
          ' 组】请重新独立判断下列编号，附对应联络表。只返回这些编号。\n' +
          prompt(group, context.rule)
      )
      .join('\n\n'),
    downloads: await resultFiles(report),
  }
}

export default {
  id: 'frame-vote',
  name: '选片回执',
  en: 'Frame Vote',
  tagline: '把同一张图换个位置，看 AI 还选不选它',
  description:
    '给视觉 AI 发送匿名编号的联络表，换位再评一次。贴回两组回答，找出漏答和反转，再取回入选原图。',
  fields: [
    {
      key: 'files',
      label: '原图',
      type: 'files',
      multiple: true,
      accept: 'image/jpeg,image/png,image/webp',
      hint: '2 至 48 张 JPEG、PNG 或 WebP，总量 64 MiB 以内。未选图片时体验 7 张合成示例卡。',
    },
    {
      key: 'rule',
      label: '选择标准',
      type: 'textarea',
      rows: 3,
      default: rule,
      required: true,
      placeholder: rule,
    },
    {
      key: 'capacity',
      label: '每张联络表最多放几张图',
      type: 'select',
      default: '6',
      options: [4, 6, 9].map((n) => ({ value: String(n), label: n + ' 张' })),
    },
    { key: 'repeat', label: '换位盲测，生成独立的 A、B 两组', type: 'checkbox', default: true },
  ],
  example,
  prepare,
  demo,
  evaluate,
  merge,
}
