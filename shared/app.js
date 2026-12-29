import def from 'virtual:app'
import { apps, escape as e, validate } from './catalog.js'
import {
  head,
  foot,
  emblem,
  table,
  notes,
  i,
  btn as b,
  $,
  popup,
  copy,
  download,
  help,
  toast,
  blob,
} from './ui.js'
const app = { ...apps.find((x) => x.id === def.id), ...validate(def) }
const root = $('#app')
let data = null,
  output = null,
  answers = '',
  active = 0,
  simulated = false,
  pristine = true,
  busy = false,
  preparedExample = false
let links = [],
  savedReply = ''
const formValue = (field, example) =>
  example && Object.hasOwn(app.example, field.key) ? app.example[field.key] : (field.default ?? '')
function field(f, example) {
  const v = formValue(f, example)
  const key = e(f.key),
    type = f.type
  const attrs = `name="${key}" ${f.required ? 'required' : ''} placeholder="${e(f.placeholder || '')}"`
  const hint = f.hint ? `<small>${e(f.hint)}</small>` : ''
  if (type === 'checkbox')
    return `<label class="toggle"><span><input type="checkbox" name="${key}" ${v === true ? 'checked' : ''}> ${e(f.label)}</span>${hint}</label>`
  let node = ''
  if (type === 'textarea')
    node = `<textarea ${attrs} rows="${f.rows || 4}" maxlength="1000000" spellcheck="false">${e(v)}</textarea>`
  else if (type === 'select')
    node = `<select ${attrs}>${f.options.map((o) => `<option value="${e(o.value)}" ${String(v) === String(o.value) ? 'selected' : ''}>${e(o.label)}</option>`).join('')}</select>`
  else if (type === 'files')
    node = `<input type="file" name="${key}" accept="${e(f.accept || '')}" ${f.multiple ? 'multiple' : ''}>`
  else
    node = `<input ${attrs} type="${type}" value="${e(v)}" ${['min', 'max', 'step']
      .filter((k) => f[k] != null)
      .map((k) => k + '="' + e(f[k]) + '"')
      .join(' ')}>`
  return `<label class="field"><span>${e(f.label)}</span>${node}${hint}</label>`
}
function layout(example = true) {
  savedReply = ''
  clear()
  pristine = example
  root.innerHTML =
    head() +
    `<main class="wrap app ${app.hue}">
 <a href="index.html" class="back">${i('ArrowLeft', 15)} 全部项目</a>
 <div class="intro app-intro">${emblem(app)}<div><div class="names"><h1>${e(app.name)}</h1><span>${e(app.en)}</span></div><p>${e(app.description)}</p></div></div>
 <div class="desk"><section class="box source"><div class="row"><h2>准备资料</h2>${b(example ? 'reset' : 'example', example ? '清空示例' : '载入示例', example ? 'X' : 'FlaskConical', 'plain', 'id="reset"')}</div>
 <form id="materials" autocomplete="off">${app.fields.map((f) => field(f, example)).join('')}
 <div id="inputError" class="error" role="alert"></div>
 <button class="primary" type="submit">生成提问 ${i('ArrowRight')}</button></form></section>
 <section class="workspace" id="work"></section></div></main>` +
    foot
  $('#materials').onsubmit = (ev) => {
    ev.preventDefault()
    guard(() => prepare(false))
  }
  $('#materials').oninput = change
  $('#materials').onchange = change
  idle()
}
function change() {
  pristine = false
  const reset = $('#reset')
  reset.textContent = '重置资料'
  reset.dataset.do = 'reset'
  const was = !!data
  if (was) {
    savedReply = simulated ? '' : answers
    clear()
    idle(
      savedReply
        ? '资料已更改。重新生成后可选择恢复上次答复，请核对编号。'
        : '资料已修改，请重新生成提问。'
    )
  }
  $('#inputError').textContent = ''
}
function values() {
  const form = $('#materials')
  return Object.fromEntries(
    app.fields.map((f) => {
      const field = form.elements.namedItem(f.key)
      return [
        f.key,
        f.type === 'checkbox' ? field.checked : f.type === 'files' ? [...field.files] : field.value,
      ]
    })
  )
}
function idle(msg = '') {
  $('#work').innerHTML = `<section class="box guide"><div class="eyebrow"><i></i> 使用步骤</div>
 <h2>${e(app.tagline)}</h2>
 ${['核对资料，生成提问', '发给你常用的 AI', '把回答贴回来，检查结果'].map((t, j) => `<div class="direction"><b>0${j + 1}</b>${t}</div>`).join('')}
 <p class="notice">${e(msg || '不会自动发送资料。试用时可以先用内置示例和模拟回复。')}</p>
 ${pristine ? b('demo', '看示例结果', 'Play', 'secondary') : b('example', '载入示例', 'FlaskConical', 'soft')}
 </section>`
}
function cleanupLinks() {
  links.forEach((url) => URL.revokeObjectURL(url))
  links = []
}
function clear() {
  cleanupLinks()
  data = null
  output = null
  answers = ''
  active = 0
  simulated = false
  preparedExample = false
}
function files(files, scope) {
  if (!files?.length) return ''
  return `<div class="downloads">${files
    .map((f, j) => {
      const image = /^image\/(jpeg|png|webp)$/.test(f.mime || f.data?.type)
      let thumb = ''
      if (image) {
        const url = URL.createObjectURL(blob(f))
        links.push(url)
        thumb = `<img src="${e(url)}" alt="${e(f.name)}">`
      }
      return `<div>${thumb}${b('file', f.name, 'Download', 'soft', `data-scope="${scope}" data-index="${j}"`)}</div>`
    })
    .join('')}</div>`
}
function showPrompt() {
  const p = data.prompts[active]
  $('#question').value = p.text
  $('#copyPrompt').innerHTML = i('Copy') + ' 复制提问'
}
function ask() {
  cleanupLinks()
  const q = data.prompts
  $('#work').innerHTML =
    `<section class="box prompt"><div class="row"><h2>发送提问</h2>${b('copy', '复制提问', 'Copy', 'soft', 'id="copyPrompt"')}</div>
 ${q.length > 1 ? `<label class="field"><span>切换提问　共 ${q.length} 份</span><select id="switch">${q.map((p, j) => `<option value="${j}" ${j === active ? 'selected' : ''}>${e(p.label)}</option>`).join('')}</select></label>` : ''}
 <textarea id="question" aria-label="需要发给 AI 的问题" readonly rows="8"></textarea>
 ${notes(data.notes)}${files(data.downloads, 'prepare')}
 ${data.table ? `<details><summary>查看输入明细 ${i('ChevronDown')}</summary>${table(data.table)}</details>` : ''}</section>
 <section class="box response"><div class="row"><h2>核对回答</h2>${preparedExample ? b('simulate', '填入模拟答复', 'FlaskConical', 'plain') : ''}</div>
 ${savedReply ? b('restore', '恢复上次答复，核对编号后再用', 'RefreshCcw', 'soft') : ''}
 <textarea id="reply" rows="7" placeholder="粘贴回答，保留编号与格式。多轮答案请分行粘贴。" aria-label="AI 的回答" spellcheck="false"></textarea>
 <div class="error" id="answerError" role="alert"></div>
 ${b('evaluate', '开始核对', 'Check', 'primary')}</section>`
  if (q.length > 1)
    $('#switch').onchange = (ev) => {
      active = +ev.target.value
      showPrompt()
    }
  showPrompt()
  $('#reply').value = answers
  $('#reply').oninput = () => {
    answers = $('#reply').value
    simulated = false
    if (answers.trim()) {
      savedReply = ''
      $('#work [data-do=restore]')?.remove()
    }
  }
}
async function prepare(isDemo) {
  if (!$('#materials').reportValidity()) return
  if (data && !isDemo) {
    if (output) ask()
    scrollToWork()
    return
  }
  const v = values()
  const d = await app.prepare(v)
  clear()
  data = d
  preparedExample = pristine
  data.prompts = d.prompts || [{ label: '提问', text: d.prompt }]
  if (!data.prompts.length || !data.prompts.every((x) => typeof x.text === 'string'))
    throw Error('未能生成可用提问，请检查设置。')
  ask()
  if (isDemo) {
    await simulate()
    await evaluate(answers)
  } else scrollToWork()
}
async function simulate() {
  if (!preparedExample) return
  answers = await app.demo(data.context)
  simulated = true
  $('#reply').value = answers
}
function scrollToWork() {
  $('#work').scrollIntoView({ block: 'start' })
}
async function evaluate(reply) {
  if (!reply?.trim()) throw Error('请先粘贴 AI 的回答。')
  if (reply.length > 2_000_000) throw Error('回答超过 200 万字符，请分批核对。')
  const result = await app.evaluate(data.context, reply)
  answers = reply
  output = result
  resultPage()
}
function resultPage() {
  cleanupLinks()
  const r = output
  $('#work').innerHTML =
    `<section class="box review"><div class="row">${b('back', '返回答复', 'ArrowLeft', 'plain')}${b('export', '下载记录', 'FileText', 'plain')}</div>
 <div class="conclusion ${e(r.status)}"><div class="flag">${i(r.status === 'ok' ? 'Check' : 'TriangleAlert')} ${simulated ? '模拟示例' : '本次核对'}</div>
 <h2>${e(r.title)}</h2><p>${e(r.summary)}</p></div>
 <div class="metrics">${(r.metrics || []).map((m) => `<div><small>${e(m.label)}</small><b>${e(m.value)}</b></div>`).join('')}</div>
 ${table(r.table)}
 ${notes(r.notes)}${files(r.downloads, 'result')}</section>
 ${
   r.followup
     ? `<section class="box amend"><div class="row"><h2>定向追问</h2>${b('follow', '复制追问', 'Copy', 'soft')}</div>
 <textarea readonly rows="6" id="follow" aria-label="追问">${e(r.followup)}</textarea>
 ${app.merge ? `<label class="field"><span>追加回复</span><textarea id="add" rows="4" placeholder="只粘贴需要补充或修正的内容"></textarea></label><div class="error" id="mergeError" role="alert"></div>${b('merge', '合并并重新核对', 'RefreshCcw', 'primary')}` : ''}</section>`
     : ''
 }`
  scrollToWork()
}
function exportResult() {
  const r = output
  const lines = [
    app.name,
    simulated ? '模拟示例' : '本地核对',
    r.title,
    r.summary,
    '',
    ...(r.metrics || []).map((m) => m.label + '　' + m.value),
    '',
  ]
  if (r.table)
    for (const row of [r.table.heads, ...r.table.rows])
      lines.push(row.map((v) => String(v ?? '').replace(/[\r\n\t]+/g, ' ')).join('　|　'))
  lines.push('', ...(r.notes || []), '', '本记录可能含有私人资料，请在分享前核对。')
  download({ name: app.id + '-review.txt', data: lines.join('\n'), mime: 'text/plain;charset=utf-8' })
}
async function guard(fn) {
  if (busy) return
  busy = true
  const loader = $('#loader')
  document.querySelectorAll('.error').forEach((node) => (node.textContent = ''))
  try {
    root.inert = true
    loader.hidden = false
    await new Promise((r) => requestAnimationFrame(() => r()))
    await fn()
  } catch (error) {
    const node = $('#mergeError') || $('#answerError') || $('#inputError')
    if (!node) toast(error.message)
    else {
      node.textContent = String(error.message || '无法处理，请检查内容。').slice(0, 800)
      node.scrollIntoView({ block: 'nearest' })
    }
  } finally {
    root.inert = false
    busy = false
    loader.hidden = true
  }
}
function warnReset(example) {
  popup(
    '要替换当前内容吗？',
    `<p>将清空已填资料和核对结果。请先保存需要的内容。</p><div class="buttons">${b('close', '取消')}${b(example ? 'load' : 'empty', '继续', '', 'secondary')}</div>`
  )
}
document.addEventListener('click', (ev) => {
  const button = ev.target.closest('[data-do]')
  if (!button || busy) return
  const key = button.dataset.do
  if (key === 'close') return $('dialog').close()
  if (key === 'help') return help()
  if (key === 'reset' || key === 'example') {
    if (!pristine || answers || savedReply) return warnReset(key === 'example')
    return layout(key === 'example')
  }
  if (key === 'load' || key === 'empty') {
    $('dialog').close()
    return layout(key === 'load')
  }
  if (key === 'demo') return guard(() => prepare(true))
  if (key === 'restore') {
    const box = $('#reply')
    box.value = savedReply
    box.oninput()
    box.focus()
    return
  }
  if (key === 'simulate') return guard(simulate)
  if (key === 'evaluate') return guard(() => evaluate($('#reply').value))
  if (key === 'back') {
    ask()
    scrollToWork()
    return
  }
  if (key === 'copy') return copy($('#question').value)
  if (key === 'follow') return copy(output.followup)
  if (key === 'export') return exportResult()
  if (key === 'file')
    return download(
      (button.dataset.scope === 'prepare' ? data : output).downloads[+button.dataset.index]
    )
  if (key === 'merge')
    return guard(async () => {
      const extra = $('#add').value
      if (!extra.trim()) throw Error('请先粘贴补充内容。')
      const joined = await app.merge(data.context, answers, extra)
      await evaluate(joined)
    })
})
layout()
