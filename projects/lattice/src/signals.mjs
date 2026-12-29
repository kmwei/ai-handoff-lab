import {regressions} from './endpoints.mjs'
import {reviewChanges,reviewMarkdown} from './review.mjs'

// Conditional frequency is directional: the proportion of commits that also
// touched B among eligible commits that touched A. Exclude wide changes to
// reduce noise from repository-wide formatting and initial imports.
export function overlooked(current,changed,history) {
  const known=new Set(current.files.map(f=>f.path))
  const counts=new Map(),pairs=new Map(),touched=new Set(changed)
  const direct=new Set(current.edges.map(e=>e.from+'\0'+e.to))
  let eligible=0,skipped=0
  for(const commit of history?.commits||[]){
    const paths=[...new Set(commit.paths)]
    if(!paths.length||paths.length>20){skipped++;continue}
    eligible++
    for(const from of paths){
      if(!touched.has(from)) continue
      counts.set(from,(counts.get(from)||0)+1)
      for(const path of paths) {
        if(touched.has(path)||!known.has(path)) continue
        const key=from+'\0'+path
        if(!pairs.has(key))pairs.set(key,{from,path,count:0,examples:[],direct:direct.has(key)||direct.has(path+'\0'+from)})
        const pair=pairs.get(key)
        pair.count++
        if(pair.examples.length<4) pair.examples.push(commit.id)
      }
    }
  }
  const candidates=[]
  for(const pair of pairs.values()) {
    const total=counts.get(pair.from)
    if(pair.count>=3&&pair.count/total>=.6)candidates.push({...pair,total,percent:Math.round(100*pair.count/total)})
  }
  candidates.sort((a,b)=>b.count-a.count||b.percent-a.percent||a.path.localeCompare(b.path))
  return {eligible,skipped,total:candidates.length,candidates:candidates.slice(0,100)}
}
export function compareRevisions(before,after,history=null) {
  const review=reviewChanges(before,after)
  const current=new Map(after.files.map(f=>[f.path,f.hash]))
  const origins=new Map(before.files.map(f=>[f.path,f.hash]))
  const touched=new Set()
  for(const [path,hash] of current)if(origins.get(path)!==hash)touched.add(path)
  for(const path of origins.keys())if(!current.has(path))touched.add(path)
  const broken=regressions(before,after)
  const suggestions=overlooked(after,touched,history)
  const warnings=[...new Set([...review.warnings,...(before.warnings??[]),...(after.warnings??[]),...(history?.warnings??[])])]
  return {...review,warnings,broken,suggestions,historyAvailable:!!history?.available,
    decision:{high:review.totals.high,contracts:broken.length,suggestions:suggestions.total,
      incomplete:Boolean(review.truncated||warnings.length)}}
}

function inline(s){
  return '\x60'+String(s).replace(/[\x00-\x1f\x7f\x60<>\u2028\u2029\u202a-\u202e\u2066-\u2069]/g,'�')+'\x60'
}
export function decisionMarkdown(report,{budget=16000}={}){
  const extra=[]
  if(report.broken.length) {
    extra.push('## 已失去唯一匹配的 HTTP 调用（'+report.broken.length+'）')
    for(const {call,previous} of report.broken.slice(0,12)){
      extra.push('- '+inline(call.method+' '+call.pattern)+' · '+inline(call.path+':'+call.line)+'，原实现 '+inline(previous.path+':'+previous.line))
    }
    extra.push('仅依据静态路径和方法推断，需检查路由前缀和网关配置。')
  }
  if(report.suggestions.total){
    extra.push('## 可能漏改的文件（'+report.suggestions.total+'）')
    for(const c of report.suggestions.candidates.slice(0,12)){
      extra.push('- '+inline(c.from)+' 过去 '+c.total+' 次变更中有 '+c.count+' 次也改了 '+inline(c.path)+'。提交 '+c.examples.map(id=>inline(id.slice(0,9))).join('、'))
    }
    extra.push('单次变更超过 20 个文件时不参与计算。共同修改不代表必须同时修改。')
  }
  if(!report.historyAvailable)extra.push('未使用 Git 历史，未计算共同修改线索。')
  let suffix=''
  for(const line of extra){
    if(suffix.length+line.length+2>budget*.35)break
    suffix+='\n\n'+line
  }
  return reviewMarkdown(report,{budget:Math.max(0,budget-suffix.length)})+suffix
}
