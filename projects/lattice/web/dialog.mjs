import { candidates, escape as e, leaf } from './model.mjs'
import { icon, badge } from './icons.mjs'
import { button, ib } from './panels.mjs'
import { contextReport } from '../src/context.mjs'

const box = document.querySelector('#dialog')
let timer,
  serial = 0
export function notify(text) {
  const toast = document.querySelector('#toast')
  toast.textContent = text
  toast.classList.add('visible')
  clearTimeout(timer)
  timer = setTimeout(() => toast.classList.remove('visible'), 2500)
}
export async function copy(text) {
  try {
    await navigator.clipboard.writeText(text)
    notify('已复制到剪贴板')
    return true
  } catch {
    notify('无法访问剪贴板，请手动复制')
    return false
  }
}
function save(name, data, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([data], { type }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
function show(kind, html) {
  serial++
  box.onkeydown = null
  box.onclick = null
  box.className = kind
  box.innerHTML = html
  if (!box.open) box.showModal()
  box.scrollTop = 0
}
box.addEventListener('click', (event) => {
  if (event.target.closest('[data-action="close"]')) box.close()
  if (event.target === box) {
    const r = box.getBoundingClientRect()
    if (
      event.clientY < r.top ||
      event.clientY > r.bottom ||
      event.clientX < r.left ||
      event.clientX > r.right
    )
      box.close()
  }
})
const bar = (title, extra = '') =>
  `<div class="bar"><b>${title}</b>${extra}${ib('close', '关闭', 'x')}</div>`
export function search(model, onPick, mode = 'search') {
  const hint = { search: '搜索文件或符号，输入 @ 只搜符号', from: '选择路径起点', to: '选择路径终点' }[
    mode
  ]
  show(
    'finder',
    `<label>${icon('search', 20)}<input id="query" autocomplete="off" spellcheck="false" placeholder="${hint}" aria-label="${hint}"><kbd>Esc</kbd></label><div id="matches"></div><div class="keyhelp">↑ ↓　选择　　 Enter　打开</div>`
  )
  const input = box.querySelector('input')
  const matches = box.querySelector('#matches')
  let list = [],
    idx = 0
  function update() {
    idx = 0
    list = candidates(model, input.value, mode !== 'search')
    matches.innerHTML =
      list
        .map(
          ({ path, symbol }, i) =>
            `<button data-index="${i}" class="${i === idx ? 'on' : ''}">${symbol ? icon('code') : badge(path)}<b>${e(symbol?.name || leaf(path))}</b><small>${e(path)}${symbol ? ':' + symbol.line : ''}</small></button>`
        )
        .join('') || '<p>没有匹配结果</p>'
    matches.scrollTop = 0
  }
  function pick(i) {
    if (!list[i]) return
    box.close()
    onPick(list[i].path, list[i].symbol?.line)
  }
  box.onclick = (event) => {
    const b = event.target.closest('[data-index]')
    if (b) pick(Number(b.dataset.index))
  }
  input.oninput = update
  input.onkeydown = (event) => {
    if (event.isComposing) return
    if (event.key === 'Enter') {
      event.preventDefault()
      pick(idx)
    }
    if (!['ArrowDown', 'ArrowUp'].includes(event.key) || !list.length) return
    event.preventDefault()
    matches.children[idx].classList.remove('on')
    idx = (idx + list.length + (event.key === 'ArrowDown' ? 1 : -1)) % list.length
    matches.children[idx].classList.add('on')
    matches.children[idx].scrollIntoView({ block: 'nearest' })
  }
  update()
  input.focus()
}
export async function source(api, path, line = 1) {
  show(
    'reader',
    bar(e(path), button('line', 'L' + line, '', 'soft')) + '<pre id="source">正在读取…</pre>'
  )
  const id = serial
  try {
    const { code } = await api('/source?path=' + encodeURIComponent(path))
    if (serial !== id || !box.open) return
    const pre = box.querySelector('pre')
    const rows = code.split(/\r\n?|[\n\u2028\u2029]/)
    const height = 23
    let first = -1
    function render() {
      const start = Math.max(0, Math.floor(pre.scrollTop / height) - 25)
      if (start === first) return
      first = start
      const end = Math.min(rows.length, start + Math.ceil(pre.clientHeight / height) + 60)
      const before = '<span style="display:block;height:' + start * height + 'px"></span>'
      const after = '<span style="display:block;height:' + (rows.length - end) * height + 'px"></span>'
      pre.innerHTML =
        before +
        rows
          .slice(start, end)
          .map((text, i) => {
            const n = start + i + 1
            const content = e(text).replace(
              /\b(import|export|const|function|class|async|await|return|let|from|if|else|for|new|type|interface)\b/g,
              '<em>$1</em>'
            )
            return `<span class="code-row ${n === line ? 'hit' : ''}"><i>${n}</i>${content}</span>`
          })
          .join('') +
        after
    }
    function jump() {
      pre.scrollTop = Math.max(0, (line - 1) * height - pre.clientHeight * 0.35)
      render()
    }
    pre.onscroll = render
    box.querySelector('[data-action=line]').onclick = jump
    render()
    jump()
  } catch (err) {
    if (serial === id) box.querySelector('pre').textContent = err.message
  }
}
export function context(model, path) {
  const md = contextReport(model.snapshot, model.graph, path)
  show(
    'reader',
    bar(
      '上下文 · ' + e(leaf(path)),
      button('save-md', '下载', 'download', 'soft') + button('copy-md', '复制', 'copy', 'primary')
    ) + `<pre class="markdown">${e(md)}</pre>`
  )
  box.querySelector('[data-action=save-md]').onclick = () =>
    save(leaf(path) + '.md', md, 'text/markdown')
  box.querySelector('[data-action=copy-md]').onclick = async (event) => {
    if (await copy(md)) event.target.closest('button').textContent = '已复制'
  }
}
export function exportMenu(model, path) {
  show(
    'info',
    bar('导出') +
      `<section><p>文件只会保存到本机。导出内容可能包含私有路径、标识符或模块名称。</p>
    ${path ? button('context', '当前文件上下文 · Markdown', 'spark', 'option') : ''}
    ${button('json', '完整索引和依赖 · JSON', 'network', 'option')}
    ${button('dot', '有向依赖图 · Graphviz DOT', 'route', 'option')}</section>`
  )
  box.onclick = (event) => {
    const action = event.target.closest('button')?.dataset.action
    if (action === 'context') return context(model, path)
    if (action === 'json')
      save(model.snapshot.project + '.json', JSON.stringify(model.snapshot, null, 2), 'application/json')
    else if (action === 'dot') {
      const quote = JSON.stringify
      const lines = ['digraph Lattice {', '  rankdir=LR;']
      for (const [from, tos] of model.graph.outgoing) {
        lines.push('  ' + quote(from) + ';')
        for (const to of tos) lines.push('  ' + quote(from) + ' -> ' + quote(to) + ';')
      }
      save(model.snapshot.project + '.dot', [...lines, '}'].join('\n'))
    } else return
    box.close()
  }
}
export function info(model, status, help) {
  const { project, duration, timestamp } = model.snapshot
  show(
    'info',
    bar(help ? '如何读图' : e(project)) +
      `<section>${
        help
          ? '<p>每个点是一个文件，颜色对应顶层目录，点越大，直接连接越多。箭头从引用方指向依赖。</p><p><b class="green">绿色</b> 是当前文件及它发出的依赖，<b class="blue">蓝色</b> 是其他文件对它的引用。拖动节点可调整位置。</p><p>影响范围沿反方向逐层查找。路径模式从起点顺着依赖找终点。点击行号查看实际引用。</p><p>统计包含类型引用和能静态解析的动态导入。运行时拼接路径、未收录模块可能缺失。大图最多绘制 110 个节点，搜索和分析使用完整索引。</p><p><kbd>Ctrl K</kbd> 搜索　<kbd>F</kbd> 专注　<kbd>0</kbd> 适应画布　<kbd>?</kbd> 帮助</p>'
          : `<p>仅本机访问 · JS / TS</p><p>上次索引　${new Date(timestamp).toLocaleString('zh-CN')}<br>耗时　${duration} ms<br>状态　${status.watching ? '监听文件变化' : '手动刷新'}<br>共 ${model.lines.toLocaleString()} 行 · ${model.symbols.length} 个符号</p>
      <p>${e(status.error || status.watchError || '')}</p><p>切换项目可将项目目录拖到启动脚本上，或在 Lattice 目录运行</p><pre>npm start -- "项目路径" --port 4174</pre>${status.canStop ? button('stop', '停止本地服务', '', 'soft') : ''}`
      }</section>`
  )
}
export function confirmChange(
  text,
  onConfirm,
  detail = '此操作将替换或移除浏览器保存的基线，不会修改源文件。'
) {
  show(
    'info',
    bar(text) +
      `<section><p>${e(detail)}</p><div class="pair">${button('close', '取消', '', 'soft')}${button('yes', '确定', '', 'primary')}</div></section>`
  )
  box.querySelector('[data-action=yes]').onclick = () => {
    box.close()
    onConfirm()
  }
}
