import { realpath,stat,readFile } from 'node:fs/promises'
import {readSnapshot} from './snapshot.mjs'

// Git and its commit subjects are only read when the user opens an analysis.
// Share in-flight reads; an index refresh invalidates the cache, including HEAD.
export async function createLibrary(root, home){
  const release = new URL('../docs/v1-index.json',import.meta.url)
  const hasRelease = root===await realpath(home) && await stat(release).then(s=>s.isFile(),()=>false)
  let revision,cache=new Map()
  const identity=await stat(root,{bigint:true})
  async function check(){
    const current=await stat(root,{bigint:true})
    if(current.dev!==identity.dev||current.ino!==identity.ino||await realpath(root)!==root)throw new Error('项目目录已替换')
  }
  async function query(method,snapshot){
    await check()
    if(method==='release'){
      if(!hasRelease)return {snapshot:null}
      return {snapshot:readSnapshot(await readFile(release,'utf8')),label:'Lattice 1.0.0'}
    }
    const {historyReport,headSnapshot}=await import('./history.mjs')
    const result=method==='history'?await historyReport(root,snapshot):await headSnapshot(root)
    await check()
    return result
  }
  return {
    hasRelease,
    get(method,snapshot){
      if(revision!==snapshot.revision){cache=new Map();revision=snapshot.revision}
      if(!cache.has(method))cache.set(method,query(method,snapshot))
      return cache.get(method)
    }
  }
}
