// Accept Lattice snapshot JSON without trusting paths as filesystem addresses.
// Discard all other values, including fields from a larger CLI report.
export function readSnapshot(text) {
  let doc
  try {doc=JSON.parse(text.replace(/^\uFEFF/,''))}catch{throw new Error('无法解析快照 JSON')}
  function assert(ok){if(!ok)throw new Error('快照结构无效，请选择 Lattice 导出的完整索引 JSON')}
  function str(x,max=4096){assert(typeof x==='string'&&x.length<=max&&!x.includes('\0'));return x}
  function line(x){assert(Number.isSafeInteger(x)&&x>0);return x}
  function list(items,n){assert(Array.isArray(items)&&items.length<=n);return items}
  assert(doc && typeof doc==='object')
  const known=new Set()
  const files=list(doc.files,10000).map(item=>{
    assert(item && typeof item==='object')
    const path=str(item.path)
    assert(path&&!known.has(path)&&!path.startsWith('/')&&!path.split('/').includes('..'))
    known.add(path)
    const hash=str(item.hash,128)
    assert(hash.length>0)
    const file={path,hash,lines:Number.isSafeInteger(item.lines)?item.lines:0}
    if(item.symbols)file.symbols=list(item.symbols,100000).map(s=>({
      name:str(s.name,65536),kind:str(s.kind,128),line:line(s.line),exported:s.exported===true,test:s.test===true
    }))
    if(item.unresolved)file.unresolved=list(item.unresolved,50000).map(s=>str(s))
    if(item.http)file.http=list(item.http,1000).map(h=>{
      assert(['server','client'].includes(h.role))
      return {role:h.role,method:str(h.method,16),pattern:str(h.pattern,512),line:line(h.line)}
    })
    return file
  })
  const edges=list(doc.edges,500000).map(edge=>{
    assert(edge&&known.has(edge.from)&&known.has(edge.to))
    return {from:edge.from,to:edge.to,line:edge.line==null?undefined:line(edge.line),kind:str(edge.kind??'import',64)}
  })
  return {files,edges,warnings:list(doc.warnings??[],100000).map(x=>str(x,65536)),timestamp:doc.timestamp||doc.date||null}
}
