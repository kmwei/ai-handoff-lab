import {
  createElement,
  ShieldCheck,
  FolderOpen,
  CircleHelp,
  ArrowUpRight,
  ArrowRight,
  ArrowLeft,
  Download,
  Upload,
  ChevronDown,
  ChevronRight,
  Check,
  FileText,
  Files,
  Plus,
  X,
  Copy,
  ClipboardPaste,
  RefreshCw,
  Image,
  Layers,
  Search,
  TriangleAlert,
  ScanText,
  Eye,
  CheckCheck,
  FileDown,
  ListChecks,
  LockKeyhole,
  ArrowRightLeft,
  MousePointerClick,
  Info,
  BookOpen,
  MoreHorizontal,
  Paperclip,
  PenLine,
  TextCursorInput,
  Trash2,
  RotateCcw,
  History,
  FileCheck,
  ScanLine,
  ZoomIn,
  SlidersHorizontal,
  SquareArrowOutUpRight,
} from 'lucide'
import { esc } from './share.js'
const icons = {
  ShieldCheck,
  FolderOpen,
  CircleHelp,
  ArrowUpRight,
  ArrowRight,
  ArrowLeft,
  Download,
  Upload,
  ChevronDown,
  ChevronRight,
  Check,
  FileText,
  Files,
  Plus,
  X,
  Copy,
  ClipboardPaste,
  RefreshCw,
  Image,
  Layers,
  Search,
  TriangleAlert,
  ScanText,
  Eye,
  CheckCheck,
  FileDown,
  ListChecks,
  LockKeyhole,
  ArrowRightLeft,
  MousePointerClick,
  Info,
  BookOpen,
  MoreHorizontal,
  Paperclip,
  PenLine,
  TextCursorInput,
  Trash2,
  RotateCcw,
  History,
  FileCheck,
  ScanLine,
  ZoomIn,
  SlidersHorizontal,
  SquareArrowOutUpRight,
}
export const $ = (s) => document.querySelector(s)
export const glyph = (key, size = 17) =>
  createElement(icons[key], { width: size, height: size, 'stroke-width': 1.85, 'aria-hidden': 'true' })
    .outerHTML
export const btn = (action, text, ico = '', cls = 'soft', extra = '') =>
  `<button type="button" class="${cls}" data-do="${action}" ${extra}>${ico ? glyph(ico) : ''}${esc(text)}</button>`
export const close = () => btn('close', '', 'X', 'tiny', 'aria-label="关闭"')
export function modal(title, content, large = false) {
  const d = $('#modal')
  d.className = large ? 'large' : ''
  d.innerHTML = `<div class="row modal-bar"><h2 id="modalTitle">${esc(title)}</h2>${close()}</div><div class="modal-content">${content}</div>`
  if (!d.open) d.showModal()
  d.scrollTop = 0
}
let timer
export function notify(message) {
  const d = $('#toast')
  d.textContent = message
  d.classList.add('visible')
  clearTimeout(timer)
  timer = setTimeout(() => d.classList.remove('visible'), 3200)
}
export function dismiss() {
  if ($('#modal').open) $('#modal').close()
}
export async function copy(value) {
  try {
    await navigator.clipboard.writeText(value)
    notify('已复制')
  } catch {
    modal(
      '请手动复制',
      `<p>浏览器未允许直接写入剪贴板。请复制下方已选中的内容。</p><textarea readonly id="manualCopy">${esc(value)}</textarea>`,
    )
    $('#manualCopy').select()
  }
}
export const art = `<svg class="figure" viewBox="0 0 328 154" fill="none" aria-hidden="true">
  <defs>
    <pattern id="dots" x="0" y="0" width="5" height="5" patternUnits="userSpaceOnUse"><circle cx="1.5" cy="1.5" r="1" fill="#152572" opacity=".36"/></pattern>
    <linearGradient id="blue" x1="0" y1="0" x2=".2" y2="1"><stop stop-color="#6172ff"/><stop offset="1" stop-color="#3146f5"/></linearGradient>
  </defs>
  <ellipse cx="181" cy="137" rx="119" ry="7" fill="#dfe4f4"/>
  <g stroke="#182967" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round">
   <g transform="translate(207 24) rotate(11 43 53)">
   <rect x="9" y="6" width="77" height="99" rx="5" fill="#9facff"/>
   <path d="M4 0h53l20 20v74q0 5-5 5H4q-4 0-4-4V5Q0 0 4 0Z" fill="#fff"/>
   <path d="M57 0v17q0 3 3 3h17" fill="#dce2ff"/>
   <path d="M16 21h21M16 33h40M16 45h46M17 74h36M17 85h18" stroke="#99a5d4" stroke-width="4"/>
   <path d="M14 59h49" stroke="#ffcf48" stroke-width="11" stroke-linecap="butt"/><path d="M17 59h40"/>
   </g>
   <path d="M95 119q-35-7-32-32c1-9-9-10-13-2-11 24 13 47 46 48" fill="#5163ff"/>
   <path d="M79 107Q77 75 99 53L101 21Q102 14 108 18L137 34Q157 29 175 35L197 18Q201 15 202 21L205 57Q220 75 219 104L216 133H92Q82 131 79 107Z" fill="url(#blue)"/>
   <path d="M88 107Q86 97 87 88Q89 118 129 122L183 121L212 108L212 130H98Q92 128 88 107Z" fill="url(#dots)" stroke="none"/>
   <ellipse cx="128" cy="76" rx="15" ry="19" fill="white" transform="rotate(7 128 76)"/>
   <ellipse cx="134" cy="75" rx="5.5" ry="10" fill="#142058" stroke="none"/>
   <path d="M142 100q5 7 11 0" stroke="white" fill="none"/>
   <path d="M210 98l30 27c8 9 19-4 11-11l-31-26" fill="#ffc943"/>
   <circle cx="189" cy="70" r="39" fill="#eff5ff"/>
   <circle cx="189" cy="70" r="31" fill="#b8e5ff"/>
   <circle cx="189" cy="70" r="25" fill="#fff" stroke="none"/>
   <ellipse cx="198" cy="69" rx="10" ry="15" fill="#17296b" stroke="none"/>
   <circle cx="201" cy="63" r="3" fill="white" stroke="none"/>
   <path d="M170 62q3-8 11-11" stroke="white" stroke-width="5"/>
   <path d="M198 116q8-5 18-14q9-6 16 1q9 10-2 20l-13 11h-22" fill="#5163ff"/>
   <path d="M91 135q-3-19 17-19q22-1 23 19Z" fill="#6675ff"/>
   <path d="M104 134v-5m10 5v-5"/>
   <path d="M52 36Q64 34 65 22Q68 34 79 36Q68 37 65 50Q62 38 52 36Z" fill="#ffcd47" stroke-width="2"/>
   <path d="M295 90l12-6m-9 14 14 2m-20 5 8 10" stroke="#4153f0" stroke-width="3.3"/>
   <path d="M236 17l1-9m7 11 8-8" stroke="#4153f0"/>
  </g></svg>`
export const logo = `<svg viewBox="0 0 40 40" width="36" height="36" fill="none" aria-hidden="true"><rect width="40" height="40" rx="12" fill="#384cf6"/><path d="M9 17v-5a3 3 0 013-3h6m4 0h6a3 3 0 013 3v5M9 23v5a3 3 0 003 3h6m4 0h6a3 3 0 003-3v-5" stroke="#fff" stroke-width="2.5" stroke-linecap="round"/><path d="M10 20q10-14 20 0-10 14-20 0" fill="#fff"/><circle cx="20" cy="20" r="4.5" fill="#384cf6"/><circle cx="21.5" cy="18.5" r="1.4" fill="#fff"/></svg>`
