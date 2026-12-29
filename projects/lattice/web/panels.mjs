import { escape as e, leaf, toTree, compare } from './model.mjs'
import { icon, badge } from './icons.mjs'

export const button = (action, label, glyph, klass = '', attrs = '') =>
  `<button data-action="${action}" class="${klass}" ${attrs}>${glyph ? icon(glyph) : ''}${label}</button>`
export const ib = (action, title, glyph) =>
  button(action, '', glyph, 'icon', `title="${title}" aria-label="${title}"`)
const empty = (text) => `<div class="empty">${text}</div>`
const title = (name, count = '') => `<h4>${name} <small>${count}</small></h4>`
function row(path, label = '', suffix = '') {
  return `<button class="row" data-path="${e(path)}" title="${e(path)}">${badge(path)}<span>${e(label || leaf(path))}</span>${suffix}</button>`
}
function tree(node, state, prefix = '', level = 0) {
  let html = ''
  for (const [name, child] of node.dirs) {
    const dir = prefix + name + '/'
    const open = !state.collapsed.has(dir)
    html += `<button class="folder" data-dir="${e(dir)}" style="--depth:${level}">${icon(open ? 'down' : 'right', 13)}${icon('folder')}<span>${e(name)}</span></button>`
    if (open) html += tree(child, state, dir, level + 1)
  }
  for (const path of node.paths) {
    html += `<button class="file ${path === state.selected ? 'on' : ''}" data-path="${e(path)}" title="${e(path)}" style="--depth:${level}">${badge(path)}<span>${e(leaf(path))}</span>${state.pins.has(path) ? icon('star', 12) : ''}</button>`
  }
  return html
}
function trace(from, to, label, style = 'jump') {
  return button(
    'trace',
    label,
    'route',
    style,
    `title="查看依赖路径" data-from="${e(from)}" data-to="${e(to)}"`
  )
}
function boundaries(policy) {
  const controls =
    '<div class="pair">' +
    button('rules', policy ? '更换规则' : '导入规则', 'file', 'soft') +
    (policy ? button('unload', '移除', '', 'soft') : '') +
    '</div>'
  if (!policy)
    return title('架构规则') + controls + '<p>选择本地规则 JSON，检查模块间不应出现的依赖。</p>'
  const { violations, ruleWarnings, size } = policy
  const messages = ruleWarnings.map((w) => '<p>' + e(w) + '</p>').join('')
  const rows = violations
    .slice(0, 100)
    .map(
      (v) =>
        `<p>${e(v.rule)}<br>${e(v.from)} → ${e(v.to)}</p>` +
        (v.from === v.to ? row(v.from) : trace(v.from, v.to, v.distance + ' 步 · 查看路径', 'soft'))
    )
    .join('')
  return (
    title('架构规则', size + ' 条') +
    controls +
    messages +
    (violations.length
      ? title('违反规则', violations.length) +
        rows +
        (violations.length > 100 ? '<p>仅显示前 100 条，请用命令行查看全部。</p>' : '')
      : empty('未发现违反规则的依赖'))
  )
}
function issues({ graph, files, snapshot }, policy) {
  const missing = [...files.values()].filter((f) => f.unresolved.length)
  return (
    boundaries(policy) +
    title('循环依赖组', graph.cycles.length) +
    (graph.cycles
      .map(
        (paths, i) =>
          `<details ${i === 0 ? 'open' : ''}><summary>第 ${i + 1} 组 · ${paths.length} 个文件</summary>${paths.map((p) => row(p)).join('')}</details>`
      )
      .join('') || empty('未检测到循环依赖')) +
    title('未解析的引用', missing.length) +
    (missing.map((f) => row(f.path) + `<p>${f.unresolved.map(e).join('<br>')}</p>`).join('') ||
      empty('无未解析的本地引用')) +
    (snapshot.warnings.length
      ? title('索引提示', snapshot.warnings.length) +
        snapshot.warnings.map((w) => `<p>${e(w)}</p>`).join('')
      : '') +
    title('被引用最多的文件') +
    graph.hubs
      .filter((p) => graph.incoming.get(p).length)
      .slice(0, 12)
      .map((p) => row(p, '', `<small>${graph.incoming.get(p).length}</small>`))
      .join('')
  )
}
function changes(model, base) {
  if (!base)
    return `<div class="intro">${icon('clock', 28)}<h3>从这里记录变更</h3><p>保存当前文件指纹和依赖关系。下一次改动后，查看哪些文件有变化，哪些模块可能受影响。</p>${button('save', '保存基线', 'plus', 'primary')}</div>`
  const diff = compare(base, model)
  const labels = { added: '新增', removed: '删除', changed: '修改', affected: '可能受影响' }
  return (
    title('本地基线') +
    `<p>${new Date(base.date).toLocaleString('zh-CN')}</p>` +
    `<div class="pair">${button('save', '更新基线', 'refresh', 'soft')}${button('forget', '移除', '', 'soft')}</div>` +
    (Object.values(diff).some((list) => list.length)
      ? Object.entries(diff)
          .filter(([, arr]) => arr.length)
          .map(
            ([key, arr]) =>
              title(labels[key], arr.length) +
              arr.map((p) => (key === 'removed' ? `<p>${e(p)}</p>` : row(p, p))).join('')
          )
          .join('')
      : empty('和基线一致')) +
    '<p>影响范围合并了基线与当前版本的反向依赖。基线仅保存在此浏览器。</p>'
  )
}
export function sidebar(model, state) {
  if (state.side === 'issues') return issues(model, state.policy)
  if (state.side === 'changes') return changes(model, state.base)
  const pins = [...state.pins].filter((path) => model.files.has(path))
  return (
    (pins.length ? title('收藏', pins.length) + pins.map((p) => row(p)).join('') : '') +
    `<div class="cap"><b>资源管理器</b>${ib('collapse', '折叠或展开所有目录', 'collapse')}</div>` +
    `<div class="tree">${tree(toTree(model.files), state)}</div>`
  )
}
export function inspector(model, state) {
  const { selected: path, tab, view, impacted, route } = state
  const file = model.files.get(path)
  const { incoming, outgoing, cycles } = model.graph
  const hasCycle = cycles.some((c) => c.includes(path))
  const pinned = state.pins.has(path)
  const head = `<div class="cap"><b>文件详情</b><div>${ib('prev', '上一个文件', 'left')}${ib('next', '下一个文件', 'right')}${ib('inspector', '收起面板', 'x')}</div></div>
    <section class="detail"><div class="file-title">${badge(path)}<h2 title="${e(path)}">${e(leaf(path))}</h2>${button('pin', '', 'star', 'icon ' + (pinned ? 'pinned' : ''), 'title="收藏文件" aria-label="收藏文件"')}</div>
    <button data-action="copy" title="复制相对路径" class="path"><span>${e(path)}</span>${icon('copy', 13)}</button>
    <div class="metrics"><div><strong>${file.lines}</strong>行代码</div><div><strong>${file.symbols.length}</strong>个符号</div><div><strong>${impacted.length}</strong>受影响文件</div></div>
    <div class="pair">${button('source', '查看源码', 'code', 'soft')}${button('context', '上下文', 'spark', 'soft')}</div>
    ${hasCycle ? button('issues', '存在循环依赖', 'refresh', 'warning') : ''}</section>`
  if (view === 'impact')
    return (
      head +
      `<section class="relations">${title('受影响文件', impacted.length)}<p>点击右侧层数，查看该文件为什么会受影响。</p>${impacted.map((r) => `<div class="link-row">${row(r.path)}${trace(r.path, path, r.distance + ' 层')}</div>`).join('') || empty('没有其他项目文件引用它')}</section>`
    )
  if (view === 'route')
    return (
      head +
      `<section class="relations">${title('最短依赖路径', route.length ? route.length - 1 + ' 步' : '')}${route.length ? route.map((p, i) => button('source', `<small>${i + 1}</small><span>${e(p)}</span>`, '', 'row', `data-file="${e(p)}" data-line="${model.references.get(p + '\0' + route[i + 1]) || 1}"`)).join('') : empty(state.target ? '没有正向路径，试试交换起点与终点。' : '选择终点查找路径。')}</section>`
    )
  const groups = [
    ['out', '依赖', outgoing.get(path)],
    ['in', '被引用', incoming.get(path)],
    ['sym', '符号', file.symbols],
  ]
  const list = groups.find((g) => g[0] === tab)[2]
  let html =
    head +
    `<nav class="rel-tabs">${groups.map(([key, label, items]) => `<button class="${tab === key ? 'on' : ''}" data-tab="${key}">${label} <small>${items.length}</small></button>`).join('')}</nav><section class="relations">`
  if (tab === 'sym') {
    html +=
      list
        .map((s) =>
          button(
            'source',
            `<i class="symbol">${s.exported ? '↗' : 'ƒ'}</i><span>${e(s.name)}</span><small>L${s.line}</small>`,
            '',
            'row',
            `data-line="${s.line}" title="${e(s.kind)}"`
          )
        )
        .join('') || empty('未找到顶层符号')
  } else {
    html +=
      list
        .map((p) => {
          const [from, to] = tab === 'in' ? [p, path] : [path, p]
          const line = model.references.get(from + '\0' + to)
          return `<div class="link-row">${row(p)}${button('source', 'L' + line, '', 'jump', `title="跳转到引用行" data-file="${e(from)}" data-line="${line}"`)}</div>`
        })
        .join('') || empty(tab === 'in' ? '没有项目内引用' : '没有项目内依赖')
    if (tab === 'out' && file.external.length)
      html +=
        title('外部模块', file.external.length) +
        `<div class="tags">${file.external.map((s) => `<code>${e(s)}</code>`).join('')}</div>`
    if (tab === 'out' && file.unresolved.length)
      html += title('未解析', file.unresolved.length) + `<p>${file.unresolved.map(e).join('<br>')}</p>`
  }
  return html + '</section>'
}
export function toolbar(model, state, hidden) {
  let notice = ''
  if (state.view === 'route')
    notice = `<div class="pair routebar">${button('from', e(leaf(state.selected)), '', 'soft')}${ib('swap', '交换起点和终点', 'swap')}${button('to', state.target ? e(leaf(state.target)) : '选择终点', '', 'soft')}</div>`
  if (state.view === 'route' && !state.route.length)
    notice += `<span>${state.target ? '未找到正向路径' : '点选图上的文件作为终点'}</span>`
  if (state.view === 'impact')
    notice += `<span>${state.impacted.length ? '可能影响 ' + state.impacted.length + ' 个文件' : '没有其他文件引用它'}</span>`
  if (hidden) notice += `<span>另有 ${hidden} 个未显示</span>`
  const dirs = [...model.palette].slice(0, 5)
  const legend = dirs
    .map(
      ([dir, color]) =>
        `<span title="高亮 ${e(dir)}" data-group="${e(dir)}"><i style="background:${color}"></i>${e(dir)}</span>`
    )
    .join('')
  return { notice, legend }
}
