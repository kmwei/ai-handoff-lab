import { impact, shortestPath } from '../src/analysis.mjs'
import { parseRules, checkRules } from '../src/rules.mjs'
import { network } from './graph.mjs'
import { icons, icon } from './icons.mjs'
import { buildModel, baseline, escape as e } from './model.mjs'
import { sidebar, inspector, toolbar } from './panels.mjs'
import { notify, search, copy, source, context, exportMenu, info, confirmChange } from './dialog.mjs'

const $ = (selector) => document.querySelector(selector)
const body = document.body
const token = $('meta[name=session]').content
const small = () => innerWidth <= 1000
let model,
  status = {},
  busy = false,
  stopped = false
const state = {
  side: 'files',
  view: 'map',
  tab: 'out',
  collapsed: new Set(),
  pins: new Set(),
  history: [],
  cursor: -1,
}
icons()
const map = network(
  $('#graph'),
  (path) => {
    if (state.view === 'route') {
      state.target = path
      renderGraph()
      return
    }
    select(path)
  },
  (path) => source(api, path)
)

async function api(path, method = 'GET') {
  const response = await fetch('/api' + path, { method, headers: { 'X-Lattice-Session': token } })
  if (response.status === 403) $('#live').dataset.expired = 'true'
  if (!response.ok) throw new Error(await response.text())
  return response.json()
}
function store(key, data) {
  try {
    localStorage.setItem(model.snapshot.id + key, JSON.stringify(data))
    return true
  } catch {
    notify('浏览器存储不足，无法保存')
    return false
  }
}
function load(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(model.snapshot.id + key)) ?? fallback
  } catch {
    return fallback
  }
}
function updateStatus(text, kind) {
  $('#live span').textContent = text
  $('#live').className = kind
}
function policies(text) {
  let result
  if (text) {
    const rules = parseRules(text)
    if (rules.length > 64) throw new Error('浏览器最多支持 64 条规则')
    result = { size: rules.length, ...checkRules(model.snapshot, model.graph, rules) }
  }
  state.policy = result
  const { graph, snapshot } = model
  const count =
    graph.cycles.length +
    snapshot.warnings.length +
    snapshot.files.filter((f) => f.unresolved.length).length +
    (result?.violations.length || 0) +
    (result?.ruleWarnings.length || 0)
  $('[data-side=issues]').innerHTML = '诊断' + (count ? `<small class="count">${count}</small>` : '')
}
function chooseRules() {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = '.json'
  input.onchange = async () => {
    const file = input.files[0]
    if (!file) return
    try {
      if (file.size > 65536) throw new Error('规则文件超过 64 KiB')
      const text = await file.text()
      if (!text.trim()) throw new Error('空规则文件')
      policies(text)
      if (store('rules', text)) notify('已载入 ' + state.policy.size + ' 条规则')
      renderLeft()
    } catch (err) {
      notify(err.message)
    }
  }
  input.click()
}
function update(snapshot) {
  const first = !model
  model = buildModel(snapshot)
  const { files, graph } = model
  $('#name').textContent = snapshot.project
  document.title = snapshot.project + ' · Lattice'
  if (first) {
    state.base = load('base', null)
    state.pins = new Set(load('pins', []))
    state.selected = load('selected', null)
    if (files.size > 100)
      for (const path of files.keys()) {
        const parts = path.split('/')
        if (parts.length > 1) state.collapsed.add(parts[0] + '/')
      }
  }
  const prior = state.history.slice(0, state.cursor + 1).filter((p) => files.has(p))
  state.history = [...prior, ...state.history.slice(state.cursor + 1).filter((p) => files.has(p))]
  state.cursor = prior.length - 1
  if (!files.has(state.target)) state.target = null
  if (!files.has(state.selected)) state.selected = graph.hubs[0]
  if (state.selected && state.history[state.cursor] !== state.selected) {
    remember(state.selected)
    state.tab = graph.outgoing.get(state.selected).length
      ? 'out'
      : graph.incoming.get(state.selected).length
        ? 'in'
        : 'out'
  }
  openParents(state.selected)
  try {
    policies(load('rules', null))
  } catch (err) {
    policies(null)
    notify(err.message)
  }
  $('#foot').textContent = `${files.size} 文件　${graph.linkCount} 条依赖　${snapshot.duration} ms`
  $('#summary').innerHTML =
    `<div>${icon('file')}<b>${files.size}</b> 文件</div><div>${icon('network')}<b>${graph.linkCount}</b> 依赖</div>`
  $('#loading').hidden = !!files.size
  if (!files.size) {
    $('#loading').innerHTML =
      '<b>未找到 JS / TS 文件</b><span>检查项目路径和忽略规则，再重新索引。</span>'
    $('#inspector').innerHTML = ''
    $('#legend').innerHTML = ''
    $('#notice').innerHTML = ''
  }
  renderLeft(true)
  renderGraph()
}
async function poll() {
  if (busy || stopped) return
  busy = true
  try {
    status = await api('/status')
    if (status.revision && model?.snapshot.revision !== status.revision) update(await api('/snapshot'))
    if (status.error) throw new Error(status.error)
    updateStatus(
      status.running ? '索引中' : status.watching ? '实时监听' : '手动模式',
      status.running ? 'running' : status.watching ? 'ok' : ''
    )
  } catch (err) {
    updateStatus('连接异常', 'error')
    if (!model) $('#loading').textContent = err.message
    else if ($('#live').title !== err.message) notify(err.message)
    $('#live').title = err.message
  } finally {
    busy = false
  }
}
function renderLeft(reveal = false) {
  const left = $('#left')
  const scroll = left.scrollTop
  left.innerHTML = sidebar(model, state)
  left.scrollTop = scroll
  for (const b of document.querySelectorAll('[data-side]'))
    b.classList.toggle('on', b.dataset.side === state.side)
  if (reveal) left.querySelector('.file.on')?.scrollIntoView({ block: 'nearest' })
}
function renderInspector() {
  if (!state.selected) return
  $('#inspector').innerHTML = inspector(model, state)
  $('[data-action=prev]').disabled = state.cursor < 1
  $('[data-action=next]').disabled = state.cursor >= state.history.length - 1
}
function renderGraph() {
  if (!state.selected) return
  const { graph } = model
  const { selected, view, target } = state
  state.impacted = impact(graph, selected)
  state.route = target ? shortestPath(graph, selected, target) : []
  let paths = null
  if (view === 'impact') paths = [selected, ...state.impacted.map((r) => r.path)]
  if (view === 'route' && target) paths = state.route.length ? state.route : [selected, target]
  const hidden = map.render(model, view, selected, paths)
  const { notice, legend } = toolbar(model, state, hidden)
  $('#notice').innerHTML = notice
  $('#legend').innerHTML = legend
  for (const b of document.querySelectorAll('[data-view]'))
    b.classList.toggle('on', b.dataset.view === view)
  renderInspector()
}
function openParents(path) {
  if (!path) return
  for (const dir of state.collapsed) if (path.startsWith(dir)) state.collapsed.delete(dir)
}
function remember(path) {
  state.history = state.history.slice(0, state.cursor + 1)
  state.history.push(path)
  if (state.history.length > 200) state.history.shift()
  state.cursor = state.history.length - 1
}
function select(path, fromHistory = false) {
  if (!model.files.has(path)) {
    notify('文件已不在索引中')
    return
  }
  if (!fromHistory && path !== state.selected) remember(path)
  state.selected = path
  state.tab = model.graph.outgoing.get(path).length
    ? 'out'
    : model.graph.incoming.get(path).length
      ? 'in'
      : 'out'
  store('selected', path)
  openParents(path)
  renderLeft(true)
  renderGraph()
  closePanels()
}
function picker(mode) {
  search(
    model,
    (path, line) => {
      if (mode === 'to') {
        state.target = path
        renderGraph()
        return
      }
      if (mode === 'search') state.view = 'map'
      select(path)
      if (line) source(api, path, line)
    },
    mode
  )
}
function closePanels() {
  body.classList.remove('show-left', 'show-right')
}
function togglePanel(which) {
  if (small()) {
    const was = body.classList.contains('show-' + which)
    closePanels()
    if (!was) body.classList.add('show-' + which)
  } else {
    if (body.classList.contains('focus')) {
      body.classList.remove('focus')
      body.classList.toggle('hide-left', which === 'right')
      body.classList.toggle('hide-right', which === 'left')
    } else body.classList.toggle('hide-' + which)
  }
}
function setBase(value) {
  if (!store('base', value)) return
  state.base = value
  renderLeft()
  notify(value ? '已保存当前基线' : '已移除基线')
}
async function action(name, data = {}) {
  if (name === 'refresh') {
    if ($('#live').dataset.expired) return location.reload()
    try {
      await api('/refresh', 'POST')
      updateStatus('索引中', 'running')
      await poll()
    } catch (err) {
      notify(err.message)
    }
    return
  }
  if (name === 'sidebar') return togglePanel('left')
  if (name === 'inspector') return togglePanel('right')
  if (name === 'close-panels') return closePanels()
  if (!model) return
  const path = state.selected
  switch (name) {
    case 'rules':
      chooseRules()
      break
    case 'unload':
      store('rules', null)
      policies(null)
      renderLeft()
      break
    case 'trace':
      state.target = data.to
      state.view = 'route'
      select(data.from)
      break
    case 'expand':
      body.classList.toggle('focus')
      break
    case 'help':
    case 'project':
      info(model, status, name === 'help')
      break
    case 'search':
    case 'to':
    case 'from':
      picker(name)
      break
    case 'plus':
      map.zoom(1.22)
      break
    case 'minus':
      map.zoom(1 / 1.22)
      break
    case 'reset':
      map.reset()
      break
    case 'fit':
      map.fit()
      break
    case 'copy':
      await copy(path)
      break
    case 'context':
      context(model, path)
      break
    case 'export':
      exportMenu(model, path)
      break
    case 'source':
      await source(api, data.file || path, Number(data.line) || 1)
      break
    case 'prev':
    case 'next': {
      const i = state.cursor + (name === 'prev' ? -1 : 1)
      if (state.history[i]) {
        state.cursor = i
        select(state.history[i], true)
      }
      break
    }
    case 'swap':
      if (!state.target) {
        picker('to')
        break
      }
      {
        const next = state.target
        state.target = path
        select(next)
      }
      break
    case 'pin':
      if (state.pins.has(path)) state.pins.delete(path)
      else state.pins.add(path)
      store('pins', [...state.pins])
      renderLeft()
      renderInspector()
      break
    case 'issues':
      state.side = 'issues'
      renderLeft()
      if (small()) {
        closePanels()
        togglePanel('left')
      } else body.classList.remove('focus', 'hide-left')
      break
    case 'save':
      if (state.base) confirmChange('更新基线？', () => setBase(baseline(model.snapshot)))
      else setBase(baseline(model.snapshot))
      break
    case 'forget':
      confirmChange('移除基线？', () => setBase(null))
      break
    case 'collapse':
      if (state.collapsed.size) state.collapsed.clear()
      else
        for (const path of model.files.keys())
          if (path.includes('/')) state.collapsed.add(path.split('/')[0] + '/')
      renderLeft()
      break
  }
}
document.addEventListener('click', (event) => {
  if (event.target.closest('[data-action=stop]')) {
    confirmChange(
      '停止本地服务？',
      async () => {
        try {
          await api('/stop', 'POST')
          stopped = true
          body.innerHTML =
            '<div id="loading">服务已停止，可关闭此页面。重新运行 Start-Lattice.cmd 即可启动。</div>'
        } catch (err) {
          notify(err.message)
        }
      },
      '所有连接到这个端口的窗口将会断开。不会修改项目文件。'
    )
    return
  }
  if (event.target.closest('dialog')) return
  const b = event.target.closest('button,[data-action]')
  if (!b) return
  const d = b.dataset
  if (d.action) return action(d.action, d)
  if (!model) return
  if (d.path) select(d.path)
  if (d.dir) {
    if (state.collapsed.has(d.dir)) state.collapsed.delete(d.dir)
    else state.collapsed.add(d.dir)
    renderLeft()
  }
  if (d.side) {
    state.side = d.side
    renderLeft()
    $('#left').scrollTop = 0
  }
  if (d.tab) {
    state.tab = d.tab
    renderInspector()
  }
  if (d.view && state.selected) {
    state.view = d.view
    renderGraph()
    if (d.view === 'route' && !state.target) picker('to')
  }
})
$('#legend').addEventListener('mouseover', (event) => {
  const group = event.target.closest('[data-group]')
  if (group) map.highlight(group.dataset.group)
})
$('#legend').addEventListener('mouseleave', () => map.highlight(''))
document.addEventListener('keydown', (event) => {
  if (stopped || $('#dialog').open || event.isComposing) return
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    action('search')
    return
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return
  if (event.key === 'Escape') {
    closePanels()
    body.classList.remove('focus')
  }
  const key = { '?': 'help', f: 'expand', 0: 'fit', '+': 'plus', '-': 'minus', '/': 'search' }[event.key]
  if (key) {
    event.preventDefault()
    action(key)
  }
})
window.addEventListener('resize', () => {
  if (!small()) closePanels()
})
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) poll()
})
poll()
setInterval(() => {
  if (!document.hidden) poll()
}, 1300)
