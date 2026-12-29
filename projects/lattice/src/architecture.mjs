import {analyze} from './analysis.mjs'

export function groupOf(path,depth){
  const parts=path.split('/')
  parts.pop()
  return parts.slice(0,depth).join('/') || '.'
}

export function architecture(snapshot,depth=1) {
  if(!Number.isInteger(depth)||depth<1||depth>8)throw new RangeError('目录深度须在 1 至 8 之间')
  const folders=new Map(),byFile=new Map()
  const languages=new Map()
  let lines=0, symbols=0,external=0
  for(const file of snapshot.files) {
    const name=groupOf(file.path,depth)
    byFile.set(file.path,name)
    if(!folders.has(name)) folders.set(name,{path:name,files:0,lines:0,internal:0,incoming:0,outgoing:0,unresolved:0,public:0})
    const group=folders.get(name)
    group.files++
    group.lines+=file.lines||0
    group.unresolved+=file.unresolved?.length||0
    group.public+=file.symbols?.filter(s=>s.exported).length||0
    const lang=file.language||inferLanguage(file.path)
    if(!languages.has(lang))languages.set(lang,{name:lang,files:0,lines:0})
    const stats=languages.get(lang)
    stats.files++
    stats.lines+=file.lines||0
    lines+=file.lines||0
    external+=file.external?.length||0
    symbols+=file.symbols?.length||0
  }
  const links=new Map(),seen=new Set()
  let crossing=0
  for(const edge of snapshot.edges) {
    const {from,to}=edge
    const a=byFile.get(from), b=byFile.get(to)
    if(!a||!b) continue
    const pair=from+'\0'+to
    if(seen.has(pair))continue
    seen.add(pair)
    if(a===b) folders.get(a).internal++
    else {
      folders.get(a).outgoing++
      folders.get(b).incoming++
      crossing++
    }
    const key=a+'\0'+b
    if(!links.has(key)) links.set(key,{from:a,to:b,count:0,samples:[]})
    const row=links.get(key)
    row.count++
    if(row.samples.length<12)row.samples.push(edge)
  }
  const groups=[...folders.values()].sort((a,b)=>b.files-a.files||a.path.localeCompare(b.path,'en'))
  const connections=[...links.values()].sort((a,b)=>b.count-a.count)
  const graph=analyze({files:groups,edges:connections.filter(l=>l.from!==l.to)})
  for(const group of groups){
    group.inboundGroups=graph.incoming.get(group.path).length
    group.outboundGroups=graph.outgoing.get(group.path).length
    group.externalShare=group.outgoing+group.internal?group.outgoing/(group.outgoing+group.internal):null
  }
  return {
    depth,groups,connections,cycles:graph.cycles,
    languages:[...languages.values()].sort((a,b)=>b.lines-a.lines),
    totals:{files:snapshot.files.length,lines,symbols,groups:groups.length,edges:seen.size,crossing,external}
  }
}

export function inferLanguage(path) {
  if(/\.pyi?$/i.test(path))return 'Python'
  if(/\.go$/i.test(path))return 'Go'
  if(/\.rs$/i.test(path))return 'Rust'
  return /\.[cm]?tsx?$/i.test(path)?'TypeScript':'JavaScript'
}

// The detail pane uses the complete index, not the capped samples in a report.
export function boundaryEdges(snapshot,depth,from,to) {
  const byFile=new Map(snapshot.files.map(f=>[f.path,groupOf(f.path,depth)]))
  const seen=new Set(),rows=[]
  for(const edge of snapshot.edges){
    if(byFile.get(edge.from)!==from||byFile.get(edge.to)!==to)continue
    const key=edge.from+'\0'+edge.to
    if(seen.has(key))continue
    seen.add(key)
    rows.push(edge)
  }
  return rows
}
