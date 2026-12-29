import {
  createElement,
  TableProperties,
  ArrowLeftRight,
  Images,
  CalendarClock,
  TextQuote,
  Workflow,
  Captions,
  PackageCheck,
  SlidersHorizontal,
  PanelTopClose,
  ShieldCheck,
  ArrowUpRight,
  Box,
  ArrowLeft,
  ArrowRight,
  Copy,
  Download,
  Check,
  FlaskConical,
  RefreshCcw,
  ChevronDown,
  TriangleAlert,
  Info,
  Compass,
  FileUp,
  FolderOpen,
  Search,
  FileText,
  Play,
  Grid2X2,
  X,
  BookOpen,
} from 'lucide'
import { escape as e } from './catalog.js'
const icons = {
  TableProperties,
  ArrowLeftRight,
  Images,
  CalendarClock,
  TextQuote,
  Workflow,
  Captions,
  PackageCheck,
  SlidersHorizontal,
  PanelTopClose,
  ShieldCheck,
  ArrowUpRight,
  Box,
  ArrowLeft,
  ArrowRight,
  Copy,
  Download,
  Check,
  FlaskConical,
  RefreshCcw,
  ChevronDown,
  TriangleAlert,
  Info,
  Compass,
  FileUp,
  FolderOpen,
  Search,
  FileText,
  Play,
  Grid2X2,
  X,
  BookOpen,
}
export const i = (icon, size = 17) =>
  createElement(icons[icon], { width: size, height: size, 'stroke-width': 1.85, 'aria-hidden': 'true' })
    .outerHTML
export const $ = (sel) => document.querySelector(sel)
export const btn = (doWhat, text, icon = '', style = 'soft', attrs = '') =>
  `<button type="button" class="${style}" data-do="${doWhat}" ${attrs}>${icon ? i(icon) : ''}${e(text)}</button>`
export const head =
  () => `<header><div class="wrap row"><a href="index.html" class="brand" aria-label="AI Handoff Lab 首页"><svg width="39" height="39" viewBox="0 0 40 40" aria-hidden="true"><rect width="40" height="40" rx="11" fill="#11493d"/><path d="M7 18L17 8H32L22 18Z" fill="#c7fa75"/><path d="M8 32V21H21L32 10V21L21 32Z" fill="white"/><path d="M21 32V21L32 10V21Z" fill="#87cba9"/></svg>AI Handoff <span>Lab</span></a>
<div class="tools"><span>${i('ShieldCheck')} 离线可用</span>${btn('help', '使用说明', 'BookOpen', 'plain')}<a href="https://github.com/kmwei/ai-handoff-lab" target="_blank" rel="noreferrer noopener">GitHub ${i('ArrowUpRight', 15)}</a></div></div></header>`
export const foot = `<footer class="wrap row"><span>AI Handoff Lab　/　MIT</span><span>资料仅在当前页面处理，离开前请下载需要的结果。</span></footer>`
let timer
export function toast(msg) {
  const status = $('#toast')
  status.textContent = msg
  status.hidden = false
  clearTimeout(timer)
  timer = setTimeout(() => (status.hidden = true), 4300)
}
export function popup(title, html) {
  const d = $('dialog')
  d.innerHTML = `<div class="row"><h2>${e(title)}</h2>${btn('close', '', 'X', 'plain', 'aria-label="关闭"')}</div>${html}`
  if (!d.open) d.showModal()
  d.scrollTop = 0
}
export function help() {
  popup(
    '用你习惯的 AI',
    `<h3>先跑一次示例</h3><p>每个项目都有自带的测试材料和模拟答复。点「看示例结果」可以直接观察会检出哪些问题。</p><h3>换成自己的内容</h3><p>点「清空示例」或编辑表单，把生成的问题和所需附件发给你选的 AI。把带编号的回答粘贴回来，再核对明细。要求独立盲测时请分开对话。</p>
 <h3>检查结果</h3><p>页面只检查列出的规则。未检出异常不能保证事实、排版或决定正确。请复核结果后再使用。</p><h3>本机处理</h3><p>页面不自动上传资料，也不主动把输入写入本地存储。关闭页面前请自行保存结果。剪贴板、导出文件和将要分享的内容可能包含敏感信息。</p>`
  )
}
export async function copy(text) {
  try {
    await navigator.clipboard.writeText(text)
    toast('已复制到剪贴板')
  } catch {
    popup('请手动复制', '<textarea readonly id="copybox" rows="10">' + e(text) + '</textarea>')
    $('#copybox').select()
  }
}
export function blob(file) {
  return file.data instanceof Blob
    ? file.data
    : new Blob([file.data], { type: file.mime || 'text/plain;charset=utf-8' })
}
export function download(file) {
  const url = URL.createObjectURL(blob(file)),
    link = document.createElement('a')
  link.download = String(file.name || 'result.txt').replace(/[\\/:*?<>|"\u0000-\u001F]/gu, '_')
  link.href = url
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}
export const emblem = (app) => `<div class="emblem ${app.hue}">${i(app.icon, 26)}</div>`
export function notes(items) {
  return (items || [])
    .map((msg) => `<p class="note">${i('Info', 15)}<span>${e(msg)}</span></p>`)
    .join('')
}
export function table(data, limit = 120) {
  if (!data?.rows?.length) return ''
  const cells = data.rows
    .slice(0, limit)
    .map(
      (row, j) =>
        `<tr class="${e(data.states?.[j] || '')}">${row.map((x) => `<td>${e(x)}</td>`).join('')}</tr>`
    )
    .join('')
  return `<div class="sheet" tabindex="0"><table><thead><tr>${data.heads.map((x) => `<th>${e(x)}</th>`).join('')}</tr></thead><tbody>${cells}</tbody></table></div>${data.rows.length > limit ? `<small>仅预览前 ${limit} 行，共 ${data.rows.length} 行。下载完整核对记录可查看全部。</small>` : ''}`
}
