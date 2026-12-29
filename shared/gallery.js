import { head, foot, i, btn, emblem, $, help } from './ui.js'
import { escape as e, groups } from './catalog.js'
import items from 'virtual:catalog'
let filter = -1
function list() {
  const q = $('#search').value.toLowerCase().trim()
  const subset = items.filter(
    (app) =>
      (filter < 0 || app.group === filter) &&
      (!q ||
        [app.name, app.en, app.tagline, app.description, groups[app.group]]
          .join(' ')
          .toLowerCase()
          .includes(q))
  )
  $('#tiles').innerHTML =
    subset
      .map(
        (app) => `<a class="tile ${app.hue}" href="${app.id}.html">
 <div class="row">${emblem(app)}<small>${app.num} / 10</small></div>
 <div class="names"><h2>${e(app.name)}</h2><span>${e(app.en)}</span></div><p>${e(app.tagline)}</p>
 <div class="row bottom"><small>${groups[app.group]}</small>${i('ArrowUpRight', 20)}</div></a>`
      )
      .join('') || '<div class="empty">没有匹配的项目。换一个词，或选择全部。</div>'
  $('#filters').innerHTML = ['全部项目', ...groups]
    .map((t, j) =>
      btn(
        'group',
        t,
        '',
        filter === j - 1 ? 'choice on' : 'choice',
        'data-id="' + (j - 1) + '" aria-pressed="' + (filter === j - 1) + '"'
      )
    )
    .join('')
}
$('#app').innerHTML =
  head() +
  `<main class="wrap landing"><section class="intro">
 <div><div class="eyebrow"><i></i> 10 个开源工具</div><h1>让 AI 的回答，<br class="mobile">经得起<span>核对。</span></h1>
 <p>选择一个任务，生成问题，贴回答复。把漏掉的、算错的、前后不一致的地方找出来。</p></div>
 <svg class="drawing" viewBox="0 0 310 165" fill="none" aria-hidden="true">
 <g stroke="#133d35" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
 <path d="M53 128 16 100l95-36 114 36-78 51z" fill="#95bfaf"/><path d="M16 100v9l132 47 77-43v-13l-78 42z" fill="#235e50"/>
 <g transform="rotate(14 150 90)"><rect x="101" y="19" width="141" height="105" rx="8" fill="#f9c47b"/><path d="M112 45h80m-80 13h64m-64 14h40"/></g>
 <g transform="rotate(-9 111 85)"><rect x="52" y="18" width="125" height="112" rx="8" fill="#fff"/><path d="M68 39h72M68 51h41M68 104h75M68 115h50" stroke="#a7beb7" stroke-width="4"/>
 <rect x="67" y="67" width="90" height="21" rx="4" fill="#c8f572" stroke="none"/><path d="M77 78h63"/></g>
 <path d="m225 89 58 35q10 8 1 19-7 7-17 0l-56-39z" fill="#184b42"/>
 <circle cx="191" cy="72" r="49" fill="#c7f473"/><circle cx="191" cy="72" r="39" fill="#f8fff1"/>
 <path d="m172 73 13 13 26-29" stroke-width="8"/><path d="M255 24l9-14m-1 28 19-5M36 48 17 38m20-2-7-17" stroke-width="4"/>
 </g></svg></section>
 <section class="row toolbar"><div id="filters"></div><label class="search">${i('Search')}<input id="search" type="search" aria-label="搜索项目" placeholder="搜索项目"></label></section>
 <section id="tiles" aria-live="polite"></section></main>` +
  foot
list()
$('#search').addEventListener('input', list)
document.addEventListener('click', ({ target }) => {
  const b = target.closest('button')
  if (!b) return
  if (b.dataset.do === 'group') {
    filter = +b.dataset.id
    list()
  }
  if (b.dataset.do === 'help') help()
  if (b.dataset.do === 'close') $('dialog').close()
})
