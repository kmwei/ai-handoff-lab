import {escape as e} from './model.mjs'
import {icon} from './icons.mjs'
import {act,date,empty,heading,metricRow,panel,fileRef,tabs,warnings,paginate,tag,filterInput,matches,receipt} from './widgets.mjs'

const status={added:['新增','mint'],modified:['修改','sky'],deleted:['删除','coral']}
const priority={high:['优先','coral'],medium:['核对','amber'],info:['提示','sky']}
const link=(a,b)=>`<button class="link-trace" data-trace="${e(a)}" data-end="${e(b)}">${icon('route')} 查看路径</button>`

function picker(options,value) {
  return `<label class="chooser">对比基线<select id="compare-base" aria-label="对比基线">${options.map(o=>`<option value="${e(o.id)}" ${value===o.id?'selected':''}>${e(o.name)}</option>`).join('')}</select></label>`
}
function card(left,right=''){
  return `<div class="audit-row"><div>${left}</div>${right}</div>`
}
function changeCard(c,model) {
  const exp=(sign,list,tone)=>list?.length?`<div class="exports ${tone}">${sign} ${list.slice(0,12).map(e).join(', ')}${list.length>12?' …':''}</div>`:''
  return card(`<div class="inline">${tag(...status[c.status])}${fileRef(c.path,null,model.files.has(c.path))}</div>${exp('−',c.removedExports,'coral')}${exp('+',c.addedExports,'mint')}`)
}

export function reviewPage(ctx) {
  const {model,ui,report:r,options,base}=ctx
  const tools=act('checkpoint','保存快照','plus')+act('upload','导入 JSON','file')+(r?act('markdown','下载审查报告','download','primary'):'')
  const intro=heading('REVIEW','变更审查','对比当前工作区与所选版本。文件名可跳到地图，行号可打开当前源码。',tools)
  if(!r)return intro+empty('还没有可用的基线','保存一份当前快照，下一次编辑后就可以对比。也可以导入过去导出的索引。')
  const t=r.totals,extra=r.broken.length
  const metrics=metricRow([
    ['变更文件',t.changes,'+'+t.added+' 新增　~'+t.modified+' 修改　−'+t.deleted+' 删除'],
    ['优先核对',t.high+extra,extra+' 个 HTTP 匹配发生变化',t.high+extra?'coral':'mint'],
    ['受影响文件',t.affected,'按新旧版本的反向依赖推断','sky'],
    ['候选测试',t.tests,'未自动执行','lavender']
  ])
  const select=`<div class="comparebar">${picker(options,base.id)}${icon('arrow')}<span>工作区 <b>#${model.snapshot.revision}</b></span>${tag(t.addedEdges+' 条新增依赖','mint')}${tag(t.removedEdges+' 条移除依赖','coral')}</div>`
  const choices=[['findings','审查线索',t.findings+extra+r.suggestions.total],['changes','文件变化',t.changes],['affected','影响范围',t.affected],['tests','测试建议',t.tests],['edges','依赖差异',t.addedEdges+t.removedEdges]]
  const section=ui.review||((t.findings+extra+r.suggestions.total)?'findings':'changes')
  const header=tabs('review',choices,section)
  const ref=(p,line)=>fileRef(p,line,model.files.has(p))
  let content='',hint=''
  const results=(rows,draw)=>paginate(rows,ui.page,draw)||empty(ui.query?'没有匹配结果':'这一项没有记录')
  if(section==='findings'){
    const filtered=[
      ...r.broken.map(b=>({kind:'broken',...b,path:b.call.path})),
      ...r.findings,
      ...r.suggestions.candidates.map(c=>({kind:'suggestion',...c}))
    ].filter(f=>matches(ui.query,f.path,f.message,f.kind,f.from,f.call?.pattern))
    content=results(filtered,f=>{
      if(f.kind==='broken')return card(`<div class="inline">${tag('接口','coral')}${ref(f.path,f.call.line)}</div><p>${e(f.call.method)} ${e(f.call.pattern)} 原来对应 ${e(f.previous.path)}，现在没有唯一匹配。请核对方法、路径与网关前缀。</p>`)
      if(f.kind==='suggestion')return card(`<div class="inline">${tag('可能漏改','amber')}${ref(f.path)}</div><p>${e(f.from)} 过去 ${f.total} 次变更中有 ${f.count} 次同时修改这里。${f.direct?'存在直接依赖。':'没有直接依赖。'}</p><small>${f.examples.map(id=>e(id.slice(0,9))).join(' · ')}</small>`)
      return card(`<div class="inline">${tag(...priority[f.severity])}${ref(f.path,f.version==='after'?f.line:null)}</div><p>${e(f.message)}</p>${f.version==='before'?'<small>基线'+(f.line?' L'+f.line:'')+'</small>':''}`)
    })
    hint=r.historyAvailable?'共同修改至少 3 次，且占来源文件变更的 60% 及以上，才会提示可能漏改。一次涉及超过 20 个文件的提交会跳过。':'没有可用的 Git 历史，未推断共同修改关系。'
  }
  if(section==='changes'){
    content=results(r.changes.filter(c=>matches(ui.query,c.path,...c.addedExports.slice(0,20),...c.removedExports.slice(0,20))),c=>changeCard(c,model))
    hint='这里显示文件内容变化和导出名称变化。导出名称相同的函数仍可能改变了参数或行为。'
  }
  if(section==='affected'){
    content=results(r.affected.filter(a=>matches(ui.query,a.path,a.via,a.source)),a=>card(
      `<div class="inline">${tag(a.distance+' 层','sky')}${ref(a.path,a.version==='after'?a.line:null)}</div><p>${a.version==='before'?'基线':'当前'} · 通过 ${e(a.via)}${a.distance>1?' 依赖 '+e(a.source):''}</p>`,
      a.version==='after'?link(a.path,a.source):''))
    hint='同一文件只显示一条最短解释。基线中的旧引用可能已从当前工作区删除。'
  }
  if(section==='tests'){
    content=results(r.tests.filter(a=>matches(ui.query,a.path,a.source)),a=>card(`<div class="inline">${tag(a.distance?'依赖证据':'候选','lavender')}${ref(a.path)}</div><p>${e(a.reason)} ${a.source?e(a.source):''}</p>`))
    hint='每条记录都有推断理由。这里只建议优先检查哪些测试，不会执行目标项目的脚本。'
  }
  if(section==='edges'){
    const rows=[...r.dependencies.added.map(d=>({...d,newLink:true})),...r.dependencies.removed].filter(d=>matches(ui.query,d.from,d.to))
    content=results(rows,d=>card(`<div class="inline">${tag(...status[d.newLink?'added':'deleted'])}${ref(d.from,d.newLink?d.line:null)}${icon('arrow')}${ref(d.to)}</div>`))
    hint='按有向文件对比较。移动同一条引用的行号不会被视为新增依赖。'
  }
  const summary=`<div class="stack">${panel('核对顺序',`<div class="verdict">${bar('优先',t.high+extra,t.findings+extra,'coral')}${bar('建议',t.medium,t.findings+extra,'amber')}${bar('提示',t.info,t.findings+extra,'sky')}</div>${receipt('严重度表示建议的核对顺序。调用方可能只使用了模块的其他导出。')}`)}
    ${panel('共同修改',r.suggestions.total?`<p>有 ${r.suggestions.total} 对文件经常一起变化，但这次只改了一侧。</p>${act('suggest','查看审查线索','right')}`:`<p>${r.historyAvailable?'没有达到阈值的候选文件。':'当前没有可用的 Git 记录。'}</p>`)}
    ${panel('审查依据',`<p>基线有 ${base.snapshot.files.length} 个文件，当前索引有 ${model.files.size} 个文件。</p>${act('review-json','导出审查 JSON','download')}`)}</div>`
  return intro+select+metrics+warnings(r.warnings)+`<div class="columns"><div class="card"><div class="panel-top">${header}${filterInput(ui.query)}</div>${receipt(hint)}${content}</div>${summary}</div>`
}

function bar(label,n,max,color){
  return `<div class="bar-row ${color}"><span>${e(label)}</span><i><b style="width:${Math.round(n/Math.max(max,1)*100)}%"></b></i><strong>${n}</strong></div>`
}

function commitList(history,ui,model){
  const visible=history.commits.filter(c=>matches(ui.query,c.subject,c.id,...c.paths.slice(0,10000)))
  const body=paginate(visible,ui.page,c=>`<details class="commit"><summary><span>${e(c.subject||'未填写提交标题')}</span><small>${e(c.id.slice(0,8))} · ${date(c.date)} · ${c.paths.length} 个文件</small></summary><div class="commit-files">${c.paths.slice(0,100).map(p=>fileRef(p,null,model.files.has(p))).join('')||'<p>没有索引内变更</p>'}${c.paths.length>100?'<p>仅显示前 100 个</p>':''}</div></details>`,25)
  return body||empty('没有匹配的提交')
}

function activity(history) {
  const recent=history.commits.slice(0,40).reverse()
  const max=Math.max(1,...recent.map(c=>c.paths.length))
  return `<div class="activity">${recent.map(c=>`<i style="height:${Math.max(3,Math.round(c.paths.length*100/max))}%" title="${e(c.id.slice(0,8))} · ${c.paths.length} 个文件"></i>`).join('')}</div><div class="spread"><small>${date(recent[0]?.date)}</small><small>${date(recent.at(-1)?.date)}</small></div>`
}
export function timelinePage(ctx) {
  const {history:h,model,ui,options}=ctx
  const header=heading('TIMELINE','版本历史','从 Git 记录和本地快照回看项目如何演化。',act('checkpoint','保存快照','plus','primary')+act('upload','导入 JSON','file'))
  const checkpoints=options.map(o=>card(`<div class="inline">${icon(o.id==='head'?'route':'clock')}<b>${e(o.name)}</b></div><p>${e(o.info)} ${date(o.date)}</p>`,`<div class="tools">${act('compare','对比','arrow','soft',`data-id="${e(o.id)}"`)}${o.saved?act('remove','删除','','quiet',`data-id="${e(o.id)}"`):''}</div>`)).join('')
  const shelf=panel('可对比的版本',checkpoints||empty('还没有快照','保存当前状态或导入旧版索引。'))
  if(!h?.available)return header+`<div class="columns">${shelf}<div class="stack">${panel('当前工作区',`<p>${e(h?.reason||'未读取到 Git 历史')}</p>${receipt('仍然可以对比本地保存的快照。最近 8 次工作区版本仅保留在当前页面的内存中，受容量限制。')}`)}${panel('快照保存位置','<p>手动保存的快照存放在此浏览器中，只包含索引、符号和文件指纹。最多保存 20 份。</p>')}</div></div>`
  const stats=metricRow([['分支',h.branch||'分离状态',h.head.slice(0,10)],['已分析提交',h.commits.length,'第一父链 · 最近 80 次'],['工作区变更',h.changes.length,'相对 HEAD','sky'],['共同修改',h.pairs.length,'至少一起变更两次','lavender']])
  const section=ui.history||'commits'
  const modes=tabs('history',[['commits','提交'],['pairs','共同修改'],['changes','工作区'],['versions','快照']],section)
  let rows=''
  if(section==='commits') rows=commitList(h,ui,model)
  if(section==='pairs') rows=paginate(h.pairs.filter(x=>matches(ui.query,x.a,x.b)),ui.page,p=>card(`<div class="inline">${fileRef(p.a,null,model.files.has(p.a))}${icon('swap')}${fileRef(p.b,null,model.files.has(p.b))}</div>`,tag(p.together+' 次','lavender')))||empty('没有重复出现的共同修改')
  if(section==='changes')rows=paginate(h.changes.filter(x=>matches(ui.query,x.path)),ui.page,c=>card(`<div class="inline">${tag(...status[c.status])}${fileRef(c.path,null,model.files.has(c.path))}</div>`))||empty('未发现工作区变化')
  const left=`<div class="card"><div class="panel-top">${modes}${section!=='versions'?filterInput(ui.query,'筛选记录…'):''}</div>${section==='versions'?checkpoints:rows}</div>`
  const hotspots=h.hotspots.slice(0,10).map(f=>`<div class="spread">${fileRef(f.path,null,model.files.has(f.path))}${tag(f.commits+' 次','sky')}</div>`).join('')
  return header+stats+warnings(h.warnings)+`<div class="columns">${left}<div class="stack">${panel('每次提交涉及的文件数',activity(h))}${panel('高频变更',hotspots||empty('暂无记录'))}${receipt('提交只统计索引范围内的文件。共同修改不一定存在静态依赖。')}</div></div>`
}
