import {escape as e} from './model.mjs'
import {icon,badge} from './icons.mjs'

export const count=n=>new Intl.NumberFormat('zh-CN').format(n)
export function date(value){
  if(!value)return '—'
  const d=new Date(value)
  if(!Number.isFinite(d.getTime()))return '—'
  return new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(d)
}
export const empty=(label,detail='')=>`<div class="blank">${icon('info',22)}<strong>${e(label)}</strong><p>${e(detail)}</p></div>`
export function act(action,label,glyph='',klass='soft',attr=''){
  return `<button class="${klass}" data-cmd="${action}" ${attr}>${glyph?icon(glyph):''}${e(label)}</button>`
}
export function heading(eyebrow,label,description,controls=''){
  return `<div class="headline"><div><div class="kicker">${e(eyebrow)}</div><h1>${e(label)}</h1><p>${e(description)}</p></div><div class="tools">${controls}</div></div>`
}
export function metricRow(entries) {
  return `<div class="kpis">${entries.map(([label,value,note,tone])=>`<div class="kpi"><p>${e(label)}</p><b class="${tone||''}">${e(typeof value==='number'?count(value):value)}</b><small>${e(note)}</small></div>`).join('')}</div>`
}
export const heading2=(title,aside='')=>`<div class="subhead"><h2>${e(title)}</h2>${aside}</div>`
export const panel=(title,body,aside='',className='')=>`<section class="card ${className}">${heading2(title,aside)}${body}</section>`
export function fileRef(path,line,exists=true){
  if(!exists)return `<span class="old-path" title="${e(path)}">${e(path)}</span>`
  return `<button class="ref" data-open="${e(path)}" title="${e(path)}">${badge(path)}<span dir="ltr">${e(path)}</span></button>${line?lineRef(path,line):''}`
}
export const lineRef=(path,line)=>`<button class="where" data-show="${e(path)}" data-line="${line}" title="查看此行">L${line}</button>`
export function tabs(key,entries,selected){
  return `<nav class="tabs">${entries.map(([id,label,n])=>`<button data-choice="${key}" data-value="${id}" class="${selected===id?'on':''}">${e(label)}${n!=null?' <small>'+count(n)+'</small>':''}</button>`).join('')}</nav>`
}
export function warnings(rows){
  if(!rows?.length)return ''
  return `<details class="notes"><summary>${icon('info')} ${rows.length} 条分析提示</summary>${rows.slice(0,100).map(w=>'<p>'+e(w)+'</p>').join('')}</details>`
}
export function paginate(items,position,draw,limit=40) {
  const start=Math.min(position,Math.max(0,Math.ceil(items.length/limit)-1))*limit
  const body=items.slice(start,start+limit).map(draw).join('')
  if(items.length<=limit)return body
  return body+`<div class="pager">${act('previous','上一页','left','soft',start===0?'disabled':'')}<small>${start+1} – ${Math.min(start+limit,items.length)} / ${items.length}</small>${act('next','下一页','right','soft',start+limit>=items.length?'disabled':'')}</div>`
}
export function tag(text,color=''){return `<span class="pill ${color}">${e(text)}</span>`}
export function filterInput(query,hint='筛选文件…'){
  return `<label class="quick-filter">${icon('search')}<input autocomplete="off" data-filter aria-label="${e(hint)}" placeholder="${e(hint)}" value="${e(query)}"/></label>`
}
export function matches(query,...strings) {
  if(!query)return true
  return strings.some(s=>String(s||'').toLowerCase().includes(query.toLowerCase()))
}
export function receipt(text){
  return `<div class="explain">${icon('info')}<p>${e(text)}</p></div>`
}
