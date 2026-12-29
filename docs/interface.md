Each apps/<id>/index.js is a browser ESM default export. Implement this exact contract. No global DOM work at module load. All text is plain, Chinese. Each app's test.mjs must also work with Node 24 and no DOM, testing core parts as needed.

```js
export default {
  id: 'row-relay', name:'行归位', en:'Row Relay',
  tagline:'短至 28 个汉字的场景描述', description:'两句简明的使用说明，说明怎样交给 AI，怎样检查。',
  fields: [
    {key:'input',label:'名称',type:'textarea',placeholder:'',hint:'可选',rows:6,required:true},
    // types textarea, text, number, select (options:[{value:'a',label:'A'}]), checkbox, files (multiple, accept:'image/*')
    // file fields always optional in demo. number supports min, max, step; default optional for all.
  ],
  example: {input:'示例内容'}, // object prefilled when user clicks 示例. All non-boolean fields are STRINGS, checkbox is boolean, files are File[].
  async prepare(values) {
    return {
      context: {}, // arbitrary private state, kept in memory only
      prompt:'发送给 AI 的提问', // or prompts:[{label:'第一轮',text:'...'},{label:'第二轮',text:'...'}], do not include gold answers
      notes:['可选的注意事项'],
      table:{heads:['A','B'],rows:[['a','b']],states:['warn']}, // optional preview, rows are arrays of strings or numbers. states optional each ok/warn/bad/neutral
      downloads:[{name:'sample.csv',data:'text or Blob or Uint8Array',mime:'text/csv'}], // optional. if image/*, provide Blob, shown as thumbnail by app.
    }
  },
  async demo(context){return '模拟回答，需包含可定位的错误'} , // receives context from prepare(example). If multiple answers needed, return a SINGLE string containing all groups in documented format for one textarea
  async evaluate(context,reply) { // reply always a single string. Must not mutate context or depend on prior calls
    return {
      title:'发现 1 处冲突',summary:'说明结果',status:'warn', // 'ok'/'bad'/'warn'
      metrics:[{label:'已完成',value:5}], // 2 to 4 entries
      table:{heads:['名称','问题'],rows:[['A','冲突']],states:['warn']},
      notes:[],followup:'只追问问题项的可复制消息',downloads:[] // all optional, same format as prepare
    }
  },
  // OPTIONAL merge(context,previousReply,additionalReply) returns new single string (awaitable). The UI offers a second textarea for supplemental correction when provided. Never assume other app state.
}
```

Throw new Error('清晰的中文建议') on bad user inputs. Escape CSV/HTML formulas where relevant. Write documentation in your directory. No shared dependencies except npm-approved modules, no remote URLs at runtime. You own apps/<id>/ only. The application shell renders actions, plaintext, forms, tables and downloads. Each project is bundled individually and also discoverable via a gallery. No export of user data happens automatically.
