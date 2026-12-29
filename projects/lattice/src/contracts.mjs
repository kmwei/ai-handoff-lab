// A deliberately small recognizer for common HTTP declarations. We tokenize
// source text rather than running framework code or importing target packages.
// Only literal, project-relative paths survive. Query strings never leave this module.
const verbs = new Set(['GET','POST','DELETE','PATCH','PUT','HEAD','OPTIONS','ANY'])
const routes = new Set(['app','router','server','api','fastify','bp','blueprint','r','engine','service','mux'])
const consumers = new Set(['axios','requests','httpx','ky','client','http','request','session'])
const codeToken=/[A-Za-z_$][\w$]*|\d+|\S/y
const maxTokens=180000

function quoted(source,start,quote) {
  const triple=source.slice(start,start+3)===quote.repeat(3)
  const closing=triple?quote.repeat(3):quote
  let i=start+closing.length
  while(i<source.length){
    if(source[i]==='\\'){i+=2; continue}
    if(source.startsWith(closing,i)) return i+closing.length
    if(!triple && quote!=='\x60' && /[\r\n]/.test(source[i])) return i
    i++
  }
  return i
}

function lex(text,language,onComment){
  const py=language==='Python'
  const out=[]
  let cursor=0,line=1
  while(cursor<text.length && out.length<maxTokens){
    const start=cursor,ch=text[start]
    if(/\s/.test(ch)){
      if(ch==='\n'||(ch==='\r' && text[start+1]!=='\n'))line++
      cursor++
      continue
    }
    const comment=py?ch==='#':text.startsWith('//',start)
    if(comment) {
      const end=text.indexOf('\n',start)
      cursor=end<0?text.length:end
      onComment(text.slice(start,cursor),line)
    }else if(!py && text.startsWith('/*',start)) {
      const end=text.indexOf('*/',start+2)
      cursor=end<0?text.length:end+2
    }else if(ch==='"'||ch==='\x60'||(ch==="'"&&language!=='Rust')){
      cursor=quoted(text,start,ch)
      const raw=text.slice(start,cursor)
      const valid=raw.endsWith(ch)&&raw.length<1024&&!raw.startsWith(ch.repeat(3))
      out.push({value:valid?raw.slice(1,-1):'',literal:true,line})
    }else{
      codeToken.lastIndex=start
      const value=codeToken.exec(text)?.[0]??ch
      cursor+=value.length
      out.push({value,line})
    }
    for(let j=start;j<cursor;j++) if(text[j]==='\n') line++
  }
  return out
}
function methods(tokens,open,fallback) {
  const result=[]
  let depth=1
  for(let j=open+2;j<Math.min(open+130,tokens.length);j++) {
    const t=tokens[j]
    if(t.literal)continue
    if(['[','{','('].includes(t.value))depth++
    if([']','}',')'].includes(t.value))depth--
    if(!depth)break
    if(t.value==='method' && tokens[j+1]?.value===':') {
      const value=tokens[j+2]
      return value?.literal?[value.value.toUpperCase()]:[]
    }
    if(t.value==='methods' && tokens[j+1]?.value==='='){
      for(let k=j+2;k<Math.min(j+25,tokens.length);k++){
        if(tokens[k].literal)result.push(tokens[k].value.toUpperCase())
        if([']',')'].includes(tokens[k].value))break
      }
      return result
    }
  }
  return [fallback]
}
export function scanContracts(text,language){
  if(!text.includes('/'))return []
  const output=[],used=new Set()
  function record(role,method,path,line){
    if(!verbs.has(method)||!path.startsWith('/')||path.startsWith('//'))return
    const pattern=path.split(/[?#]/,1)[0].replace(/\$\{[^{}\n]{1,120}\}/g,'{value}')
    if(pattern.length>512||/[\s\\\x00-\x1f"'\x60]/.test(pattern))return
    const key=[role,method,pattern,line].join(' ')
    if(used.has(key)||output.length>=1000)return
    used.add(key)
    output.push({role,method,pattern,line})
  }
  const tokens=lex(text,language,(comment,line)=>{
    const m=/^(?:\/\/|#)\s*@lattice-(route|call)\s+([A-Z]+)\s+(\/\S*)\s*$/.exec(comment)
    if(m)record(m[1]==='call'?'client':'server',m[2],m[3],line)
  })
  const v=i=>tokens[i]?.value
  for(let i=0;i<tokens.length-2;i++){
    if(tokens[i].literal||v(i+1)!=='(') continue
    const name=v(i),method=name.toUpperCase(),line=tokens[i].line
    const receiver=v(i-1)==='.'?v(i-2)?.toLowerCase():null
    let arg=i+2
    if(language==='Python' && ['f','r'].includes(v(arg)))arg++
    if(!tokens[arg]?.literal || ![',',')'].includes(v(arg+1)))continue
    const path=v(arg)
    if(name==='fetch' && (!receiver||['globalthis','window'].includes(receiver))) {
      for(const m of methods(tokens,i+1,'GET'))record('client',m,path,line)
    }else if(language==='Go' && ['HandleFunc','Handle'].includes(name) && (receiver==='http'||routes.has(receiver))){
      const match=/^([A-Z]+) (\/.*)$/.exec(path)
      record('server',match?.[1]??'ANY',match?.[2]??path,line)
    }else if(language==='Rust' && v(i-1)==='[' && v(i-2)==='#' && verbs.has(method)){
      record('server',method,path,line)
    }else if(receiver && routes.has(receiver)){
      if(['route','Route'].includes(name) && language==='Python'){
        for(const m of methods(tokens,i+1,'GET'))record('server',m,path,line)
      } else if(verbs.has(method)||method==='ALL')record('server',method==='ALL'?'ANY':method,path,line)
    }else if(receiver && consumers.has(receiver) && verbs.has(method)){
      record('client',method,path,line)
    }
  }
  return output.sort((a,b)=>a.line-b.line)
}
