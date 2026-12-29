import { openPdf, stampPdf, subsetPdf } from './pdf.js'
import { readDocument, splitText } from './documents.js'
import { makeProbes, buildPrompt, grade } from './probes.js'
import { demoUnits, demoOld } from './demo.js'
import {
  range,
  bounds,
  checkDocument,
  sampleIndices,
  codePrompt,
  repair,
  snapshot,
  restore,
  replay,
} from './session.js'
import { esc as e, save, textblob, htmlReport } from './share.js'
import { $, btn as b, modal, dismiss, notify, copy, glyph } from './ui.js'
import { note, homeView, shell, askView, resultsView } from './views.js'
const initial = () => ({
  current: null,
  old: null,
  compare: false,
  input: { current: 'file', old: 'file' },
  text: { current: '', old: '' },
  config: false,
  lang: 'zh',
  mode: 'text',
  range: '',
  focus: '',
  limit: 6,
  stage: 'home',
  session: null,
  active: [],
  skipped: [],
  prompt: '',
  reply: '',
  round: 0,
  history: [],
  filter: 'all',
  pdfBlob: null,
  seed: 1,
})
let s = initial(),
  busy = false,
  previewURL = '',
  viewOrder = 0
const app = $('#app')
const frame = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 5)))
const isPDF = (name) => /\.pdf$/i.test(name)
function render(stage = s.stage, top = true) {
  s.stage = stage
  const output = { home: homeView, ask: askView, result: resultsView }[stage](s)
  app.innerHTML = shell(stage, output, s.session)
  if (top) window.scrollTo({ top: 0, behavior: 'instant' })
}
function error(msg) {
  const line = $('#error')
  if (!line || $('#modal').open) {
    notify(msg)
    return
  }
  line.textContent = msg
  line.scrollIntoView({ block: 'nearest' })
}
function progress(n) {
  const bar = $('#processing')
  if (bar) bar.value = n
}
async function waitFor(message, fn) {
  if (busy) return
  busy = true
  app.inert = true
  const bar = document.createElement('div')
  bar.className = 'processing'
  bar.innerHTML = `<div role="status">${e(message)}<progress id="processing" max="1"></progress></div>`
  document.body.append(bar)
  try {
    await frame()
    return await fn()
  } finally {
    bar.remove()
    busy = false
    app.inert = false
  }
}
async function run(fn) {
  if (busy) return
  try {
    await fn()
  } catch (err) {
    error(
      err instanceof SyntaxError
        ? '无法读取该文件，请检查格式和内容。'
        : String(err.message || '操作没有完成，请重试。').slice(0, 350),
    )
  }
}
function reset() {
  for (const type of ['current', 'old']) s[type]?.close?.()
  s = initial()
}
function discardCheck() {
  s.session = null
  s.history = []
  s.active = []
  s.reply = ''
  s.pdfBlob = null
  s.skipped = []
  s.filter = 'all'
}
async function addFile(type, file) {
  if (!file) return
  if (file.size > bounds.maxFile || file.size === 0) throw new Error('请选择非空文件，最大 32 MB。')
  const doc = await waitFor('正在本机读取资料…', async () => {
    const bytes = new Uint8Array(await file.arrayBuffer())
    const pdf = isPDF(file.name)
    const result = pdf ? await openPdf(bytes, progress) : await readDocument(bytes, file.name)
    try {
      return { ...result, name: file.name, pdf, bytes: pdf ? bytes : null, chars: checkDocument(result) }
    } catch (err) {
      result.close?.()
      throw err
    }
  })
  s[type]?.close?.()
  s[type] = doc
  if (type === 'current') {
    s.range = ''
    s.mode = doc.pdf && doc.chars < 24 ? 'code' : 'text'
  }
  render('home', false)
}
function pasted(type) {
  const name = type === 'current' ? '粘贴的文字' : '旧版文字'
  if (s.input[type] !== 'paste' || !s.text[type].trim())
    throw new Error('请先选择' + (type === 'current' ? '当前' : '旧版') + '文件或粘贴文字。')
  const content = splitText(s.text[type])
  return { ...content, name, chars: checkDocument(content) }
}
function ask(questions) {
  s.active = questions
  s.reply = ''
  s.prompt = (s.session.mode === 'code' ? codePrompt : buildPrompt)(questions, s.session.lang)
  render('ask')
}
async function generate(shuffle = false, demo = false) {
  let cur = s.current || pasted('current'),
    code = s.mode === 'code'
  const old = !code && s.compare ? s.old || pasted('old') : null
  const include = range(s.range, cur.units.length)
  let selected,
    skipped = [],
    pdfBlob = null
  const seed = shuffle ? s.seed + 1 : s.seed
  await waitFor(code ? '正在生成带核对条的副本…' : '正在选择可核对的原文…', async () => {
    if (code) {
      const indices = sampleIndices(cur.units.length, include, s.limit)
      const out = await stampPdf(cur.bytes, indices, progress)
      selected = out.probes
      pdfBlob = out.blob
    } else {
      const result = makeProbes(cur.units, {
        previous: old?.units || [],
        seed,
        include,
        limit: s.limit,
        focus: s.focus.trim(),
      })
      selected = result.probes
      skipped = result.skipped
    }
  })
  if (!selected.length) {
    if (!s.current && s.input.current !== 'paste') {
      s.current = cur
      render('home', false)
    }
    throw new Error(
      cur.pdf
        ? '这些页没有足够独特的原文。可以改用图文核对码。'
        : '没有足够独特的原文，请提供更长的片段或更换抽查范围。',
    )
  }
  if (shuffle && JSON.stringify(selected) === JSON.stringify(s.active)) {
    notify('这个范围暂无其他合适的抽查题')
    return
  }
  s.current = cur
  s.old = old
  s.pdfBlob = pdfBlob
  s.skipped = skipped
  s.seed = seed
  s.filter = 'all'
  s.history = []
  s.session = {
    name: cur.name,
    oldName: old?.name || '',
    mode: s.mode,
    total: cur.units.length,
    probes: selected,
    rounds: [],
    lang: s.lang,
    demo,
  }
  ask(selected)
  if (old && !selected.some((p) => p.previous))
    notify('未找到可用同一短语定位的版本差异，本次只核对当前原文。')
}
function evaluate(reply) {
  if (!reply.trim()) throw new Error('请先粘贴 AI 的回复。')
  if (reply.length > bounds.maxReply) throw new Error('回复超出 16 万字符，请仅保留题号和答案。')
  const r = s.session
  const rounds = [...r.rounds, { ids: s.active.map((p) => p.id), reply }]
  if (rounds.length > bounds.maxRound) throw new Error('本次已达到 24 轮，请另开一次抽查。')
  const history = replay({ ...r, rounds }, grade)
  if (
    !history.at(-1).rows.some((t) => t.round === history.length && t.actual) &&
    history.at(-1).extras.length
  ) {
    throw new Error('没有识别到有效的题号和答案，请用「Q01 | 答复」格式，每题一行。')
  }
  r.rounds = rounds
  s.history = history
  s.round = history.length - 1
  s.filter = 'all'
  render('result')
}
function fake() {
  return s.active
    .map(
      (q, j) =>
        q.id +
        ' | ' +
        (s.session.rounds.length
          ? q.expected
          : j === s.active.length - 1
            ? '?'
            : q.previous?.includes('98 元')
              ? q.previous
              : q.expected),
    )
    .join('\n')
}
function warnings() {
  return !!s.current || !!s.session || !!s.old || !!s.text.current || !!s.text.old
}
function confirmClear() {
  modal(
    '结束当前抽查？',
    `<p>内容只在这个页面中保留。新建后会清空当前工作区。</p><div class="controls">${s.session ? b('save', '保存进度', 'Download') : ''}${b('reset', '清空并新建', 'Plus', 'primary')}</div>`,
  )
}
function preview(type) {
  const d = s[type],
    first = d.units.slice(0, 500)
  modal(
    d.name,
    `<p>共 ${d.units.length} 个位置。${d.units.length > 500 ? '预览仅展示前 500 个。' : ''}${type === 'current' ? '可在抽查设置里指定序号。' : ''}</p>
    <select id="pv" data-type="${type}" aria-label="预览位置">${first.map((u, j) => `<option value="${j}">${j + 1}　${e(u.label)}</option>`).join('')}</select>
    <div id="pvtext"></div><div id="pvimage"></div>`,
    true,
  )
  return pageView(type, 0)
}
function clearImage() {
  viewOrder++
  if (previewURL) URL.revokeObjectURL(previewURL)
  previewURL = ''
}
async function pageView(type, index) {
  clearImage()
  const n = viewOrder,
    doc = s[type],
    text = doc.units[index].text
  $('#pvtext').innerHTML =
    `<pre>${e(text.slice(0, 3000)) || '本页没有可读取的文字'}${text.length > 3000 ? '\n…（仅预览前 3000 字符）' : ''}</pre>`
  if (doc.pdf) {
    $('#pvimage').textContent = '正在渲染页面…'
    const result = await doc.render(index)
    if (n !== viewOrder || !$('#pvimage')) return
    previewURL = URL.createObjectURL(result)
    $('#pvimage').innerHTML = `<img src="${e(previewURL)}" alt="原页预览">`
  }
}
const prompts = () => {
  const r = s.session,
    rows = s.history.at(-1).rows.filter((t) => t.status !== 'hit')
  return repair(rows, r.lang)
}
let restoreCandidate = null
async function openProgress(file) {
  if (!file) return
  if (file.size > 10 * 1024 ** 2) throw new Error('进度文件过大。')
  const r = restore(await file.text())
  restoreCandidate = r
  modal(
    '打开抽查进度',
    `<h3>${e(r.name)}</h3><p>${r.probes.length} 个问题，已核对 ${r.rounds.length} 轮。进度文件没有原始 PDF，无法从中导出页面。</p>${note('请只打开可信的进度文件。打开后将替换当前页面的内容。', 'TriangleAlert')}${b('confirmOpen', '打开记录', 'FolderOpen', 'primary')}`,
  )
}
const help = () =>
  modal(
    '怎样抽查 AI 收到的资料',
    `
<h3>1　选择同一份资料</h3><p>如果已经把资料发给 AI，就选相同的文件或粘贴相同的原文。可以再加一份旧版作比较。对照旧版时会优先选取定位短语一致、后文有变化的位置。</p>
<h3>2　把问题发回同一段对话</h3><p>原文抽查会请 AI 补出短语之后的原文。扫描件可选「图文核对码」，这时要把新生成的测试副本一起发给 AI。先检查哪些资料适合交给对方。</p>
<h3>3　粘贴它的完整答复</h3><p>保留题号，每题一行。工具对照原文，标出旧版、缺答及不一致。可以只追问待确认项，也能预览准备补发的原文片段。</p>
<h3>结果怎么解读？</h3><p>只表示 AI 在本次提问后能复述哪些片段。它可能刚进行了检索，也可能猜对了。不要用这个分数判断它先前是否完整读过、理解或使用了资料。核对码只测试副本上的码。</p>
<h3>本地数据</h3><p>读取与核对都在本机进行，不连接 AI 服务。关闭或刷新页面会清空当前内容。需要继续时请先保存进度，文件会包含原文片段与已提交的回复。</p>`,
  )
async function action(a, discard = false) {
  if (a === 'close') {
    dismiss()
    return
  }
  if (['confirmBack', 'confirmShuffle'].includes(a)) {
    dismiss()
    return action(a === 'confirmBack' ? 'back' : 'shuffle', true)
  }
  if (!discard && ['back', 'shuffle', 'mock'].includes(a) && s.stage === 'ask' && s.reply.trim()) {
    const code = a === 'back' ? 'confirmBack' : a === 'shuffle' ? 'confirmShuffle' : 'confirmMock'
    return modal(
      '放弃未核对的回复？',
      `<p>如果继续，尚未提交的回答会被清空。可以先返回复制或核对。</p><div class="controls">${b('close', '保留回复')}${b(code, '放弃并继续', '', 'primary')}</div>`,
    )
  }
  if (a === 'confirmMock') {
    dismiss()
    return action('mock', true)
  }
  if (a === 'help') return help()
  if (a === 'about')
    return modal(
      '回读 Readback',
      `<p>本地版 0.1.0　·　免登录，可离线</p><p>使用 PDF.js、pdf-lib、fflate、Papa Parse、saxes 与 Lucide 等开源组件。可将完整 HTML 保存在电脑上使用。</p><details><summary>开源软件授权说明</summary><pre>${e($('#credits').content.textContent)}</pre></details>`,
    )
  if (a === 'reset') {
    dismiss()
    reset()
    render('home')
    return
  }
  if (a === 'home') {
    if (warnings()) return confirmClear()
    return
  }
  if (a === 'open') return $('#sessionfile').click()
  if (a === 'confirmOpen' && restoreCandidate) {
    const r = restoreCandidate,
      history = replay(r, grade)
    reset()
    dismiss()
    s.session = r
    s.history = history
    s.lang = r.lang
    restoreCandidate = null
    if (!history.length) return ask(r.probes)
    s.round = history.length - 1
    render('result')
    return
  }
  if (a === 'save')
    return modal(
      '保存抽查进度',
      `<p>包含问题、参考原文、旧版片段和已提交的回复。未提交的草稿和原文件不会保存。请保管好这份文件。</p>${b('saveNow', '下载进度文件', 'Download', 'primary')}`,
    )
  if (a === 'saveNow') {
    save(textblob(snapshot(s.session), 'application/json'), 'Readback-' + Date.now() + '.readback')
    dismiss()
    return
  }
  if (a === 'demo') {
    if (warnings())
      return modal(
        '打开模拟示例？',
        `<p>会替换已添加的资料。</p>${b('startDemo', '查看示例', 'Eye', 'primary')}`,
      )
    a = 'startDemo'
  }
  if (a === 'startDemo') {
    dismiss()
    reset()
    s.current = {
      name: '海风市集 · 入场须知（新版）',
      units: demoUnits,
      chars: checkDocument({ units: demoUnits }),
      warnings: [],
    }
    s.old = {
      name: '海风市集 · 入场须知（旧版）',
      units: demoOld,
      chars: checkDocument({ units: demoOld }),
      warnings: [],
    }
    s.compare = true
    await generate(false, true)
    return evaluate(fake())
  }
  const [op, type] = a.split('-')
  if (['current', 'old'].includes(type)) {
    if (op === 'choose') return $('#' + type + 'file').click()
    if (op === 'preview') return preview(type)
    if (op === 'edittext') {
      s[type] = null
      render('home', false)
      $('#' + type + 'text').focus()
      return
    }
    if (op === 'remove') {
      s.text[type] = ''
      s[type]?.close?.()
      s[type] = null
      if (type === 'current') {
        s.mode = 'text'
        s.range = ''
        s.focus = ''
      }
    } else s.input[type] = op
    render('home', false)
    if (op === 'paste') $('#' + type + 'text').focus()
    return
  }
  if (a === 'codemode' || a === 'textmode') {
    s.mode = a === 'codemode' ? 'code' : 'text'
    render('home', false)
    return
  }
  if (a === 'generate' || a === 'shuffle') return generate(a === 'shuffle', !!s.session?.demo)
  if (a === 'downloadPDF') return save(s.pdfBlob, 'Readback-test-copy.pdf')
  if (a === 'copyPrompt') return copy(s.prompt)
  if (a === 'mock') {
    $('#reply').value = s.reply = fake()
    return
  }
  if (a === 'grade') return evaluate($('#reply').value)
  if (a === 'back') {
    if (s.history.length) {
      s.round = s.history.length - 1
      render('result')
      return
    }
    if (!s.current) {
      reset()
    } else discardCheck()
    render('home')
    return
  }
  if (a === 'all' || a === 'pending') {
    s.filter = a
    render('result', false)
    return
  }
  if (a === 'latest') {
    s.round = s.history.length - 1
    render('result')
    return
  }
  if (a === 'try') {
    s.session.rounds = []
    s.history = []
    return ask(s.session.probes)
  }
  if (a === 'again') {
    if (!s.current) return confirmClear()
    s.seed++
    discardCheck()
    render('home')
    return
  }
  if (a === 'edit') {
    const r = s.session,
      round = r.rounds.at(-1)
    modal(
      '检查本轮回复',
      `<p>可以修正粘贴格式。重新核对将替换本轮结果。</p><textarea id="revise" maxlength="${bounds.maxReply}">${e(round.reply)}</textarea>${b('revise', '重新核对', 'RefreshCw', 'primary')}`,
    )
    return
  }
  if (a === 'revise') {
    const r = s.session,
      round = r.rounds.pop()
    s.active = r.probes.filter((p) => round.ids.includes(p.id))
    try {
      evaluate($('#revise').value)
      dismiss()
    } catch (err) {
      r.rounds.push(round)
      throw err
    }
    return
  }
  if (a === 'export')
    return modal(
      '导出核对报告',
      `<p>生成可以离线阅读的 HTML，包含当前选择轮次及之前的结果。默认隐藏文件名、原文和回答。</p><label class="check"><input type="checkbox" id="includeText">报告中附上原文和 AI 回答</label>${b('report', '下载报告', 'FileDown', 'primary')}`,
    )
  if (a === 'report') {
    save(
      textblob(
        htmlReport(s.session, s.history.slice(0, s.round + 1), $('#includeText').checked),
        'text/html',
      ),
      'Readback-report-' + Date.now() + '.html',
    )
    dismiss()
    return
  }
  const pending = s.history.at(-1)?.rows.filter((t) => t.status !== 'hit') || []
  if (a === 'retry' && pending.length)
    return ask(s.session.probes.filter((p) => pending.some((t) => t.id === p.id)))
  if (a === 'repair') {
    modal(
      '补发原文片段',
      `<p>仅含未命中位置的相邻原文。你可以删减后复制。补发相当于提供答案，再次命中不说明先前读过资料。</p><textarea id="repair">${e(prompts())}</textarea>
      ${b('copyRepair', '复制补发内容', 'Copy', 'primary')}`,
      true,
    )
    return
  }
  if (a === 'copyRepair') {
    const content = $('#repair').value
    dismiss()
    return copy(content)
  }
  if (a === 'subset') {
    const indices = [...new Set(pending.map((t) => t.index))].sort((a, b) => a - b)
    return modal(
      '只导出待确认页',
      `<p>原文件的第 ${indices.map((n) => n + 1).join('、')} 页将被渲染成图片，并合成新的 PDF。请先检查这些页面是否包含敏感信息。</p>${b('makeSubset', '导出补发 PDF', 'FileDown', 'primary')}`,
    )
  }
  if (a === 'makeSubset') {
    dismiss()
    const indices = [...new Set(pending.map((t) => t.index))].sort((a, b) => a - b)
    const blob = await waitFor('正在重建选中的页面…', () => subsetPdf(s.current.bytes, indices, progress))
    save(blob, 'Readback-pages.pdf')
    return
  }
}
document.addEventListener('click', (event) => {
  const control = event.target.closest('button[data-do]')
  if (control) run(() => action(control.dataset.do))
})
document.addEventListener('input', ({ target: t }) => {
  if (t.dataset.text) s.text[t.dataset.text] = t.value
  if (t.id === 'range') s.range = t.value
  if (t.id === 'focus') s.focus = t.value
  if (t.id === 'reply') s.reply = t.value
  if ($('#error')) $('#error').textContent = ''
})
document.addEventListener('change', ({ target: t }) =>
  run(async () => {
    if (t.dataset.source || t.id === 'sessionfile') {
      const f = t.files[0]
      t.value = ''
      if (t.id === 'sessionfile') return openProgress(f)
      return addFile(t.dataset.source, f)
    }
    if (t.id === 'pv') return pageView(t.dataset.type, +t.value)
    if (t.id === 'round') {
      s.round = +t.value
      s.filter = 'all'
      render('result', false)
      return
    }
    if (t.id === 'compare') {
      s.compare = t.checked
      render('home', false)
      return
    }
    if (t.id === 'lang' || t.id === 'limit') {
      s[t.id] = t.id === 'limit' ? +t.value : t.value
      s.config = true
      render('home', false)
    }
  }),
)
app.addEventListener(
  'toggle',
  ({ target: t }) => {
    if (t.matches('.settings')) s.config = t.open
  },
  true,
)
document.addEventListener('dragover', (event) => {
  if (!event.dataTransfer.types.includes('Files')) return
  event.preventDefault()
  event.target.closest('[data-drop]')?.classList.add('over')
})
document.addEventListener('dragleave', (event) =>
  event.target.closest('[data-drop]')?.classList.remove('over'),
)
document.addEventListener('drop', (event) => {
  if (!event.dataTransfer.types.includes('Files')) return
  event.preventDefault()
  const drop = event.target.closest('[data-drop]')
  if (!drop || busy || $('#modal').open) return
  drop.classList.remove('over')
  if (event.dataTransfer.files.length !== 1) {
    error('一次请选择一个文件。')
    return
  }
  run(() => addFile(drop.dataset.drop, event.dataTransfer.files[0]))
})
$('#modal').addEventListener('close', () => {
  clearImage()
  $('#modal').replaceChildren()
  restoreCandidate = null
})
render()
