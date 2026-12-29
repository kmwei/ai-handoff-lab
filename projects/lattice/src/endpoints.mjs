// Keep inferred HTTP relationships separate from the source import graph.
// A route registration is evidence, never a guarantee of runtime reachability.
function normalized(pattern){
  return pattern.replace(/\/+$/,'').split('/').slice(1).map(segment=>
    /^(?::[\w-]+|\{[^{}]+\}|<[^<>]+>|\*)$/.test(segment)?'{}':segment
  )
}
function methodOk(a,b){return a===b||a==='ANY'||b==='ANY'}
function identify(x){return JSON.stringify([x.path,x.method,x.pattern])}

export function endpoints(snapshot){
  const clients=[],servers=[],buckets=new Map(),groups=new Map()
  for(const f of snapshot.files) for(const marker of f.http??[]){
    const point={path:f.path,role:marker.role,method:marker.method,pattern:marker.pattern,line:marker.line}
    if(point.role==='client')clients.push(point)
    else {
      const parts=normalized(point.pattern)
      const key=JSON.stringify([point.method,parts])
      if(!groups.has(key))groups.set(key,[])
      groups.get(key).push(point)
      const key2=parts.length+'|'+(parts[0]||'')
      if(!buckets.has(key2))buckets.set(key2,[])
      buckets.get(key2).push({parts,point})
      servers.push(point)
    }
  }
  const unused=new Set(servers)
  const matches=[]
  let comparisons=0,limited=false
  for(const call of clients){
    const parts=normalized(call.pattern)
    const keys=new Set([parts.length+'|'+(parts[0]||''),parts.length+'|{}'])
    let best=-1,targets=[],wrong=[]
    for(const key of keys) for(const candidate of buckets.get(key)??[]){
      if(++comparisons>2000000){limited=true;break}
      const {parts:segments,point}=candidate
      if(!segments.every((s,i)=>s==='{}'||s===parts[i]))continue
      if(!methodOk(point.method,call.method)) {if(wrong.length<10)wrong.push(point);continue}
      const specificity=segments.filter(s=>s!=='{}').length*2+Number(point.method===call.method)
      if(specificity>best){targets=[];best=specificity}
      if(specificity===best && targets.length<12)targets.push(point)
    }
    if(limited)break
    for(const point of targets)unused.delete(point)
    const status=targets.length===1?'matched':targets.length?'ambiguous':wrong.length?'method':'missing'
    matches.push({call,status,targets,alternatives:targets.length?[]:wrong})
  }
  const duplicates=[...groups.values()].filter(g=>g.length>1)
  return {matches,servers,unused:[...unused],duplicates,limited,totals:{
    clients:clients.length,servers:servers.length,matched:matches.filter(m=>m.status==='matched').length,
    missing:matches.filter(m=>m.status==='missing'||m.status==='method').length,
    ambiguous:matches.filter(m=>m.status==='ambiguous').length,duplicates:duplicates.length
  }}
}

export function regressions(before,after) {
  const past=endpoints(before),now=endpoints(after)
  const old=new Map(past.matches.filter(m=>m.status==='matched').map(m=>[identify(m.call),m.targets[0]]))
  const broken=[]
  for(const row of now.matches){
    const was=old.get(identify(row.call))
    if(!was||row.status==='matched') continue
    broken.push({...row,previous:was})
  }
  return broken
}
