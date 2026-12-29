'use strict'
const $ = (s) => document.querySelector(s)
const all = (s) => [...document.querySelectorAll(s)]
const esc = (str) =>
  String(str ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
const statusName = { pass: '通过', fail: '异常', warn: '需复核', unknown: '未验证' }
const paths = {
  add: 'M5 12h14M12 5v14',
  next: 'm9 6 6 6-6 6',
  x: 'M6 6l12 12M6 18 18 6',
  film: 'M3 4h18v16H3ZM7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4M7 12h10',
  check: 'm5 12 4 4 10-10',
  pass: 'm5 12 4 4 10-10',
  fail: 'M6 6l12 12M6 18 18 6',
  warn: 'M12 7v6m0 4h.01',
  unknown: 'M9 9a3 3 0 1 1 4 3c-1 .4-1 1-1 2m0 3h.01',
  help: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M9 9a3 3 0 1 1 4 3c-1 .4-1 1-1 2m0 3h.01',
  info: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 11v6m0-10h.01',
  search: 'M21 21l-5-5M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0',
  refresh: 'M21 10a9 9 0 0 0-16-4L3 9m0-6v6h6m-6 5a9 9 0 0 0 16 4l2-3m0 6v-6h-6',
  power: 'M12 3v10M6 6a9 9 0 1 0 12 0',
  menu: 'M4 6h16M4 12h16M4 18h16',
  download: 'M12 3v12m-5-5 5 5 5-5M3 15v4a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-4',
  upload: 'M12 16V3M6 9l6-6 6 6M3 15v4h18v-4',
  copy: 'M9 9h12v12H9ZM15 6V3H3v12h3',
  expand: 'M9 3H3v6m12-6h6v6M3 15v6h6m6 0h6v-6',
  clock: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 6v6l4 2',
  list: 'M9 6h12M9 12h12M9 18h12M3 6h1m-1 6h1m-1 6h1',
  split: 'M3 4h18v16H3ZM12 4v16',
  wave: 'M2 12h4l2-8 4 16 3-12 2 4h5',
  layers: 'm12 3 10 5-10 5L2 8Zm-10 9 10 5 10-5M2 16l10 5 10-5',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7Zm7 0a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
}
function icon(name, size = 17) {
  return `<svg width="${size}" height="${size}" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]}"/></svg>`
}
const when = (s) =>
  new Date(s).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
const tick = (state) => `<i class="dot ${state}">${icon(state, 14)}</i>`
const hint = (text) => `<div class="hint">${icon('info', 16)}<span>${esc(text)}</span></div>`
const closeButton = () =>
  `<button type="button" data-do="close" aria-label="关闭">${icon('x', 19)}</button>`
const button = (action, text, glyph = '', css = 'quiet') =>
  `<button type="button" class="${css}" data-do="${action}">${glyph ? icon(glyph) : ''}${esc(text)}</button>`
const metricLabel = {
  changed: '发生变化的帧数',
  fraction: '变化帧占比',
  persistent_pixels: '持续变化像素',
  pixel_floor: '像素阈值',
  suspicious: '可疑帧数',
  peak_mae: '峰值平均绝对误差',
  worst_time: '最大偏差时刻 (s)',
  aligned_mae: '对齐误差',
  best_mae: '最小误差',
  start: '开始时刻 (s)',
  stride: '抽样间隔',
  samples: '抽检帧数',
  offset_seconds: '偏移秒数',
  before_matches: '原字幕命中',
  after_matches: '新字幕命中',
  old_after: '改后保留原文',
  new_before: '改前已有新文',
  locale: '识别语言',
  samples_each: '每版采样',
  gain_db: '音量变化 (dB)',
  waveform: '波形相关性',
  envelope: '包络相似度',
  seconds: '秒',
  width: '宽度',
  height: '高度',
  fps: '帧率',
  duration: '时长',
  frames: '帧数',
  before: '修改前',
  after: '修改后',
  differences: '规格差异',
  peak_fraction: '最大变化比例',
  tracks: '轨道',
  segments: '片段',
  materials: '素材',
  subtitles: '字幕',
  keyframes: '关键帧',
  duration_us: '时长 (μs)',
  matched_segments: '命中片段',
  changed_materials: '修改素材',
}
function metrics(data) {
  return `<dl>${Object.entries(data)
    .map(
      ([key, value]) =>
        `<div><dt>${esc(metricLabel[key] || key)}</dt><dd>${esc(typeof value === 'object' ? JSON.stringify(value) : value)}</dd></div>`,
    )
    .join('')}</dl>`
}
function details(rows) {
  return rows
    .map(
      (r) =>
        `<details class="decision"><summary>${tick(r.status)}<span>${esc(r.label)}</span><em class="${r.status}">${statusName[r.status]}</em>${icon('next', 14)}</summary><div class="inset"><p>${esc(r.message)}</p>${r.metrics ? metrics(r.metrics) : ''}<small>${esc(r.id)}</small></div></details>`,
    )
    .join('')
}
function counter(data) {
  const list = Object.entries(data.verdict.counts).filter(([, v]) => v)
  return `<div class="stackbar">${list.map(([k, v]) => `<span class="${k}" style="flex:${v}"></span>`).join('')}</div><div class="legend">${list.map(([k, v]) => `<span class="${k}"><i></i>${statusName[k]} ${v}</span>`).join('')}</div>`
}
function trace(data) {
  const samples = data.samples || []
  if (!samples.length) return ''
  const total = data.media.before.duration
  const duration = Math.min(total, data.media.after.duration)
  const { start, end } = data.plan
  const buckets = Array.from({ length: Math.min(samples.length, 200) }, () => [0, 0])
  samples.forEach((s) => {
    const item =
      buckets[Math.max(0, Math.min(buckets.length - 1, Math.floor((s.time / duration) * buckets.length)))]
    item[0] = Math.max(item[0], s.allow ? s.inside : 0)
    item[1] = Math.max(item[1], s.outside)
  })
  const max = Math.max(...buckets.flat(), 0.00001)
  const series = buckets
    .map(
      ([a, b], i) =>
        `<rect x="${i * 6}" y="${59 - Math.max(2, (56 * a) / max, (56 * b) / max)}" height="${Math.max(2, (56 * a) / max, (56 * b) / max)}" width="4" rx="1.4" fill="${b > a ? '#e65038' : a ? '#168b76' : '#bdc4cb'}"><title>${((duration * i) / buckets.length).toFixed(2)} s · 区内 ${(a * 100).toFixed(3)}% · 保护区 ${(b * 100).toFixed(3)}%</title></rect>`,
    )
    .join('')
  return `<section class="signal card"><div class="between"><h3>${icon('wave')}差异时间轴</h3><small>${samples.length} 帧采样</small></div>
    <svg role="img" aria-label="修改时段差异" class="bars" preserveAspectRatio="none" viewBox="0 0 ${buckets.length * 6} 62"><rect x="${(start / duration) * buckets.length * 6}" y="0" width="${((end - start) / duration) * buckets.length * 6}" height="62" fill="#e7f6ef"/>${series}</svg>
    <div class="between times">${[0, 0.25, 0.5, 0.75, 1].map((x) => `<small>${(duration * x).toFixed(2)}s</small>`).join('')}</div>
    <div class="legend"><span class="pass"><i></i>目标区变化</span><span class="fail"><i></i>其他变化</span><span>柱高按本次峰值归一化</span></div></section>`
}
function visual(data, mode) {
  if (!data.assets['before.jpg']) return ''
  const picture = (name, label) =>
    `<button type="button" data-image="${name}" class="still"><img data-asset="${name}" alt="${label}"><span>${label}</span>${icon('expand', 16)}</button>`
  const pair = picture('before.jpg', 'A　修改前') + picture('after.jpg', 'B　修改后')
  const options = [
    ['pair', '并排对照'],
    ['delta', '差异高亮'],
    ['timeline', '关键帧'],
  ].filter(([key]) => key === 'pair' || data.assets[key === 'delta' ? 'difference.jpg' : 'timeline.jpg'])
  const frame = ((data.plan.start + data.plan.end) / 2).toFixed(2)
  return `<section class="card images"><div class="between"><h3>${icon('split')}画面证据</h3><nav class="switch">${options.map(([key, name]) => `<button data-visual="${key}" class="${mode === key ? 'selected' : ''}">${name}</button>`).join('')}</nav></div>
    <div class="stills ${mode}">${mode === 'pair' ? pair : mode === 'delta' ? picture('difference.jpg', '变化像素') : picture('timeline.jpg', '时间轴取样')}</div>
    <div class="between meta"><span>${icon('clock', 14)}${mode === 'timeline' ? '多时点' : frame + ' 秒'}　·　${data.media.before.width} × ${data.media.before.height}　·　${data.media.before.fps} fps</span>
    ${data.assets['comparison.jpg'] ? '<button data-image="comparison.jpg">局部放大 ' + icon('expand', 14) + '</button>' : ''}</div></section>`
}
function observations(data) {
  const entries = Object.entries(data.screens || {}).filter(([, name]) => data.assets[name])
  if (!entries.length) return ''
  const steps = data.checks.filter((row) => row.id.startsWith('native.') && data.screens[row.id.slice(7)])
  return `<section class="card observations"><div class="between"><h3>${icon('film')}剪映现场</h3><small>${entries.length} 张局部截图</small></div>
    ${steps
      .map((step) => {
        const id = step.id.slice(7)
        const filename = esc(data.screens[id])
        return `<button type="button" data-image="${filename}">
        <span>${esc(step.label)} ${data.native?.observations?.[id] ? `<small>${esc(when(data.native.observations[id]))}</small>` : icon('expand', 15)}</span>
        <img data-asset="${filename}" alt="${esc(step.label)}">
      </button>`
      })
      .join('')}</section>`
}
function reportHTML(data, mode) {
  const v = data.verdict
  const native = data.native?.version
  const intro = `<div class="report-title"><div><div class="kicker">${esc(data.scope_name)}<time>${when(data.created)}</time></div><h1>${esc(data.title)}</h1></div>${button('new', '新建验收', 'add', 'primary')}</div>
  <div class="verdict ${v.status}">${tick(v.status)}<div><h2>${esc(v.title)}</h2><p>${esc(v.detail)}</p></div></div>`
  const sides = `<div class="card results"><div class="between"><h3>${icon('list')}验收明细</h3><small>共 ${data.checks.length} 项</small></div>
    ${counter(data)}<div class="rows">${details(data.checks)}</div></div>`
  const metadata = `<section class="card metadata"><h3>${icon('layers')}验收范围</h3>
    ${data.plan ? `<div class="pairinfo"><div>目标时段<b>${data.plan.start.toFixed(2)} – ${data.plan.end.toFixed(2)} s</b></div><div>字幕范围<b>${data.plan.roi.map((n) => Math.round(n * 100) + '%').join(' / ')}</b></div></div><p>区域顺序为左、上、右、下。OCR 每版取三帧，忽略空白和大小写。</p>` : ''}
    ${native ? `<p>剪映 ${esc(native)} · ${esc(data.native.project)}。原生步骤来自操作员观察，视频另行检测。</p>` : ''}
    ${data.stats ? metrics(data.stats) : ''}
    ${data.scope === 'control' ? hint('合成素材用于验证检测器。要核验真正的工程，请运行剪映复测向导。') : ''}
    ${data.hashes ? `<details class="hash"><summary>文件指纹 · SHA-256</summary>${metrics(data.hashes)}</details>` : ''}</section>`
  const canSee = data.assets['before.jpg']
  return (
    intro +
    `<div class="layout"><div class="stack">${canSee ? visual(data, mode) + trace(data) + observations(data) : sides + observations(data)}${canSee ? metadata : ''}</div><div class="stack">${canSee ? sides : metadata}${!v.editable_verified ? `<div class="card next"><h3>${icon('film')}核对原生可编辑性</h3><p>在剪映里试改一条字幕，保存、重开，再交叉核对两次导出。</p>${button('trial', '打开复测向导', 'next')}</div>` : ''}</div></div><p class="foot">EditProof ${esc(data.engine)}　·　${esc(data.id)}</p>`
  )
}
