import { readSnapshot } from '../src/snapshot.mjs'

// A project keeps named checkpoints only when explicitly requested. No text
// from source files is persisted. Recent working states remain in memory.
function openDatabase() {
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open('lattice-checkpoints',1)
    request.onupgradeneeded=()=>{
      const store=request.result.createObjectStore('states',{keyPath:'id'})
      store.createIndex('project','project')
      request.result.createObjectStore('data')
    }
    request.onerror=()=>reject(request.error)
    request.onblocked=()=>reject(new Error('请关闭旧版标签页后重试'))
    request.onsuccess=()=>resolve(request.result)
  })
}
async function transaction(mode,execute) {
  const db=await openDatabase()
  try{
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction(['states','data'],mode)
      const result=execute(tx.objectStore('states'),tx.objectStore('data'))
      tx.oncomplete=()=>resolve(result.result)
      tx.onabort=()=>reject(tx.error||new Error('快照写入失败'))
    })
  }finally{ db.close() }
}

export async function checkpoints(project){
  const rows=await transaction('readonly',states=>states.index('project').getAll(project))
  return rows.sort((a,b)=>b.date-a.date)
}
export async function saveCheckpoint(project,name,snapshot) {
  const states=await checkpoints(project)
  if(states.length>=20)throw new Error('已保存 20 份快照，请先删除不需要的快照')
  const date=Date.now(),id=crypto.randomUUID()
  const record={id,project,name:name.trim().slice(0,90)||new Date(date).toLocaleString('zh-CN'),date,count:snapshot.files.length}
  const text=JSON.stringify({files:snapshot.files,edges:snapshot.edges,warnings:snapshot.warnings,timestamp:snapshot.timestamp})
  if(text.length>32*1024*1024)throw new Error('快照过大，请直接导出 JSON')
  const clean=readSnapshot(text)
  await transaction('readwrite',(states,data)=>{
    states.add(record)
    return data.add(clean,id)
  })
  return record
}
export function readCheckpoint(id){return transaction('readonly',(_,data)=>data.get(id))}
export async function dropCheckpoint(id) {
  return transaction('readwrite',(states,data)=>{
    states.delete(id)
    return data.delete(id)
  })
}
export async function fromFile(file) {
  if(file.size>32*1024*1024)throw new Error('请选择不超过 32 MiB 的快照')
  return readSnapshot(await file.text())
}
export function fingerprint(snapshot){
  return snapshot.files.map(f=>f.path+'\0'+f.hash).join('\0')
}

export function sessionStore(){
  let rows=[],last
  const maxBytes=24*1024*1024
  function capture(snapshot){
    const key=fingerprint(snapshot)
    if(last?.key===key) return
    if(last) {
      rows.unshift(last)
      let total=0
      rows=rows.filter((row,index)=>{
        total+=row.bytes
        return index<8 && total<=maxBytes
      })
    }
    const size=snapshot.files.reduce((n,f)=>n+(f.size||0),0)
    last={key,bytes:size,snapshot,id:'r'+snapshot.revision,
      name:'工作区 #'+snapshot.revision,date:snapshot.timestamp,count:snapshot.files.length}
  }
  return {capture,get rows(){return rows}}
}
