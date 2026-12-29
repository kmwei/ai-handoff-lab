import { glyph as i, btn as b, art, logo } from './ui.js'
import { esc as e, comparison } from './share.js'
import { counts, labels } from './session.js'
const accept = '.txt,.md,.markdown,.csv,.tsv,.xlsx,.docx,.pptx,.pdf,.log,.srt,.json'
export const note = (content, icon = 'Info') =>
  `<p class="note">${i(icon, 16)}<span>${e(content)}</span></p>`
export const next = (action, text, extra = '') =>
  `<button class="primary" type="button" data-do="${action}" ${extra}>${e(text)}${i('ArrowRight', 18)}</button>`
export const subtitle = (key, main) =>
  `<div class="row subhead"><b class="num">${key}</b><h2>${main}</h2></div>`
export function shell(stage, content, session) {
  const home = stage === 'home'
  return `<header><div class="wrap top"><button type="button" class="brand" data-do="home" title="回读首页">${logo}<span>回读</span><strong>Readback</strong></button>
    <nav><span class="privacy">${i('ShieldCheck', 16)}仅本机处理</span>
    ${home ? b('open', '打开进度', 'FolderOpen', 'bare') : b('save', '保存进度', 'Download', 'bare')}
    ${b('help', '使用说明', 'CircleHelp', 'bare')}</nav></div></header>
    <main class="wrap">${
      home
        ? ''
        : `<div class="row breadcrumb">${b('home', '新建抽查', 'Plus', 'bare')}
    <div class="flow"><span>1　准备资料</span>${i('ChevronRight', 14)}<b class="${stage === 'ask' ? 'active' : ''}">2　发送问题</b>${i('ChevronRight', 14)}<b class="${stage === 'result' ? 'active' : ''}">3　查看结果</b></div>
    ${session.demo ? '<mark>模拟示例</mark>' : '<span></span>'}</div>`
    }
    ${content}</main>
    <footer class="wrap"><span>${i('LockKeyhole', 14)}资料留在本机，只有你选择复制或发送的内容会离开这里。</span>${b('about', '关于回读', '', 'link')}</footer>`
}
const toggle = (a, label, active, icon = '') =>
  b(a, label, icon, active ? 'on' : '', 'aria-pressed="' + !!active + '"')
function entry(s, type) {
  const old = type === 'old',
    doc = s[type],
    pasting = s.input[type] === 'paste'
  const original = old ? '旧版资料' : '当前资料'
  const picker = `<input hidden type="file" data-source="${type}" id="${type}file" accept="${accept}">`
  if (doc)
    return `<div class="imported"><div class="docrow">${i('FileCheck', 26)}<div><h3>${e(doc.name)}</h3><small>${doc.units.length} ${doc.pdf ? '页' : '个单元'}　·　${doc.chars.toLocaleString()} 字符</small></div>
    ${s.input[type] === 'paste' ? b('edittext-' + type, '编辑', 'PenLine', 'bare', 'aria-label="编辑文字"') : ''}${b('preview-' + type, '预览', 'Eye', 'bare', 'aria-label="预览资料"')}${b('remove-' + type, '', 'X', 'tiny', 'aria-label="移除' + original + '"')}</div>
    ${doc.warnings
      .slice(0, 3)
      .map((w) => note(w, 'TriangleAlert'))
      .join('')}</div>`
  return `<div class="source">
    <div class="row">${old ? '<h3>旧版资料</h3>' : '<h2>添加资料</h2>'}
    <div class="tabs">${toggle('file-' + type, '选文件', !pasting, 'FileText')}${toggle('paste-' + type, '粘贴文字', pasting, 'TextCursorInput')}</div></div>
    ${picker}${
      pasting
        ? `<textarea id="${type}text" aria-label="${original}" data-text="${type}" placeholder="粘贴你已发给 AI 的${original}，可用空行分隔段落…">${e(s.text[type])}</textarea>`
        : `<button class="drop" type="button" data-do="choose-${type}" data-drop="${type}">
    <span class="upload">${i('Upload', 25)}</span><b>拖入${old ? '旧版文件' : '文件'}，或<span>点击选择</span></b>
    <small>PDF、Word、PPT、Excel、CSV、TXT、Markdown</small><small>单个文件最大 32 MB</small></button>`
    }</div>`
}
const check = (id, title, value) =>
  `<label class="check"><input type="checkbox" id="${id}" ${value ? 'checked' : ''}><span>${title}</span></label>`
export function homeView(s) {
  const cur = s.current,
    code = s.mode === 'code'
  return `<section class="hero"><div><h1>AI 读到你发的<span>资料</span>了吗？</h1><p>生成一组不带答案的抽查题，发给你常用的 AI。<br>贴回它的回答，看看哪里答对了、哪里漏了，是否还在用旧版。</p></div>${art}</section>
  <div class="grid"><section class="card setup">
    ${cur ? '<h2>当前资料</h2>' : ''}${entry(s, 'current')}
    ${cur?.pdf ? `<div class="pdf-mode"><span>抽查方式</span><div class="tabs">${toggle('textmode', '原文抽查', !code, 'ScanText')}${toggle('codemode', '图文核对码', code, 'Image')}</div></div>` : ''}
    ${
      code
        ? note('将生成带核对条的整份 PDF 测试副本。只验证副本中两种核对码能否被取回。')
        : `<div class="compare">${check('compare', '对照旧版', s.compare)}<small>检查 AI 有没有沿用过期内容</small></div>${s.compare ? entry(s, 'old') : ''}`
    }
    <details class="settings" ${s.config ? 'open' : ''}><summary>${i('SlidersHorizontal', 15)}抽查设置 <small>${s.limit} ${code ? '页' : '题'} · ${s.lang === 'zh' ? '中文' : '英文'}</small>${i('ChevronDown', 15)}</summary>
      <div class="settings-body"><label>${code ? '抽查页数' : '最多题数'}<select id="limit">${[2, 4, 6, 8, 12, 16].map((n) => `<option ${s.limit === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      <label>提问语言<select id="lang"><option value="zh">中文</option><option value="en" ${s.lang === 'en' ? 'selected' : ''}>English</option></select></label>
      <label>指定位置（可选）<input type="text" id="range" placeholder="例如 1,3,5-8" value="${e(s.range)}"></label>
      ${code ? '' : `<label class="focus-field">必查内容（可选，最多 18 字）<input type="text" id="focus" placeholder="例如 128 元、某个日期或项目名" value="${e(s.focus)}"></label>`}</div>
      <p class="muted">${code ? '按页码选取，实际页数不超过设置的上限。' : '按预览中的序号选取。必查内容会留在答案里，填入一处你最关心的原文即可。默认兼顾分布与版本差异。'}</p></details>
    <p id="error" role="alert"></p>
    ${next('generate', code ? '生成测试副本' : '生成抽查题')}</section>
    <aside><section class="example"><div class="row"><b>${i('ScanLine', 18)}　体验示例</b><small>模拟结果</small></div>
      <h2>改了票价，AI 跟上了吗？</h2>
      <div class="slip"><div class="row"><span>海风市集　/　入场须知</span>${i('FileText', 15)}</div>
       <div class="prices"><div><small>新版票价</small><strong>¥128</strong></div>${i('ArrowRightLeft', 22)}<div><small>AI 回答</small><strong><em>¥98</em></strong></div></div>
       <div class="stamp">${i('History', 14)} 命中旧版</div></div>
       <button data-do="demo" class="demo">查看完整示例${i('ArrowUpRight', 17)}</button>
     </section>
     <section class="tips"><h3>怎么用</h3>${['选择已发给 AI 的资料', '复制问题到同一段对话', '贴回答复，核对原文'].map((x, j) => `<div><span>${j + 1}</span>${x}</div>`).join('')}</section>
     </aside></div>`
}
export function askView(s) {
  const { session: r, active, reply } = s
  const code = r.mode === 'code',
    retry = !!r.rounds.length
  const old = active.filter((p) => p.previous).length
  return `<section class="heading"><h1>${retry ? '只追问存疑的部分' : code ? '把测试副本和问题发给 AI' : '把问题发到原来的对话'}</h1>
    <p>${e(r.name)}　·　${active.length} 题　${old ? '·　' + old + ' 处版本差异' : ''}</p></section>
    <div class="two"><section class="card work">${subtitle('1', '复制问题')}
    ${code && !retry ? `<div class="callout">${s.pdfBlob ? b('downloadPDF', '下载测试副本', 'FileDown', 'soft') : '请使用之前下载的 PDF 测试副本。'}<p>只发送带核对条的副本。副本保留原文档内容，发送前请检查。</p></div>` : ''}
    <textarea class="prompt" id="prompt" aria-label="抽查问题" readonly>${e(s.prompt)}</textarea>
    ${b('copyPrompt', '复制问题', 'Copy', 'primary')}${note(code ? '文字码和图片码分别计分，命中不代表读过正文。' : '只复制定位短语和问题，答案留在本机。发送前请检查原文片段。')}
    ${
      s.skipped.length
        ? `<details><summary>有 ${s.skipped.length} 个位置无法出题</summary>${s.skipped
            .slice(0, 30)
            .map((item) => `<p>位置 ${item.index + 1}　${e(item.reason)}</p>`)
            .join('')}</details>`
        : ''
    }</section>
    <section class="card work">${subtitle('2', '粘贴 AI 的回复')}
    <textarea id="reply" aria-label="AI 的回复" placeholder="把 AI 返回的内容完整粘贴到这里。&#10;&#10;例如&#10;Q01 | AI 抄出的内容&#10;Q02 | ?">${e(reply)}</textarea>
    <p id="error" role="alert"></p>${next('grade', '核对回答')}
    ${note('请保留题号。可以多抄几个字，找不到的内容用 ? 表示。')}
    ${r.demo ? b('mock', '填入示例回答', 'ClipboardPaste', 'link') : ''}</section></div>
    <div class="row lower">${b('back', retry ? '返回结果' : '返回调整', 'ArrowLeft', 'bare')}${!retry && s.current && !code ? b('shuffle', '换一组题', 'RefreshCw', 'bare') : ''}</div>`
}
const badges = {
  hit: 'Check',
  old: 'History',
  miss: 'MoreHorizontal',
  ambiguous: 'CircleHelp',
  mismatch: 'X',
}
export function rowView(r, open = false) {
  const compared = comparison(r)
  return `<details class="result ${r.status}" ${open ? 'open' : ''}>
  <summary><code>${e(r.id)}</code><span>${r.focus ? '<b class="focus-tag">必查</b>' : ''}${e(r.label)}</span>
  <b class="badge">${i(badges[r.status], 14)}${e(labels[r.status])}</b>${i('ChevronDown', 16)}</summary>
  <div class="detail">${r.anchor ? `<p>定位短语　<span>${e(r.anchor)}</span></p>` : ''}
   <dl><dt>${r.mode === 'code' ? '核对码' : '当前原文'}</dt><dd>${compared.current}</dd>${r.previous ? `<dt>旧版原文</dt><dd>${compared.old}</dd>` : ''}<dt>AI 回答</dt><dd>${e(r.actual) || '未提供'}</dd></dl>
   <small>第 ${r.round} 轮　·　${e(r.reason)}</small></div></details>`
}
export function resultsView(s) {
  const { session: r, history, round, filter } = s
  const view = history[round],
    rows = view.rows,
    c = counts(rows),
    pending = rows.length - c.hit
  const checked = new Set(rows.map((t) => t.index)).size,
    code = r.mode === 'code'
  const shown = rows.filter(
    (t) => filter === 'all' || (filter === 'pending' && t.status !== 'hit') || filter === t.status,
  )
  const selected = shown.find((t) => t.status !== 'hit') || shown[0]
  const live = round === history.length - 1
  const title = c.old ? '发现旧版内容' : pending ? '有 ' + pending + ' 处需要确认' : '抽查内容全部命中'
  return `<section class="heading row"><div><h1>${title}</h1><p>${e(r.name)}　·　抽查了 ${checked} / ${r.total} ${code ? '页' : '个位置'}</p></div>${b('export', '导出报告', 'FileDown', 'soft')}</section>
   <div class="score"><div><strong>${c.hit}<small> / ${rows.length}</small></strong><span>${code ? '核对码命中' : '原文命中'}</span></div>
   <section class="bars"><div>${rows.map((t) => `<b class="${t.status}" title="${t.id} ${e(labels[t.status])}"></b>`).join('')}</div>
    <div>${Object.keys(c)
      .filter((k) => c[k])
      .map((k) => `<span><i class="${k}"></i>${e(labels[k])} ${c[k]}</span>`)
      .join('')}</div></section>
    ${history.length > 1 ? `<select id="round" aria-label="切换记录">${history.map((h, j) => `<option value="${j}" ${j === round ? 'selected' : ''}>第 ${j + 1} 轮 · ${counts(h.rows).hit} 处命中</option>`).join('')}</select>` : ''}
   </div>
   ${
     code
       ? `<div class="channels">${['text', 'image']
           .map((channel) => {
             const group = rows.filter((t) => t.channel === channel)
             return `<span>${channel === 'text' ? '文字码' : '图片码'}命中 ${counts(group).hit} / ${group.length}</span>`
           })
           .join('')}</div>`
       : ''
   }
   <div class="grid review"><section class="card list">
    <div class="row"><h2>逐条核对</h2><div class="tabs">${toggle('all', '全部', filter === 'all')}${toggle('pending', '待确认 ' + pending, filter === 'pending')}</div></div>
    ${view.extras.length ? `<details class="extras"><summary>有未识别的回复内容</summary>${view.extras.map((v) => `<p>${e(v)}</p>`).join('')}</details>` : ''}
    ${shown.map((t) => rowView(t, selected === t)).join('') || '<p>没有待确认项。</p>'}
   </section>
   <aside><section class="card actions"><h2>${live ? (pending ? '处理待确认项' : '完成本轮抽查') : '历史记录'}</h2>
     ${
       !live
         ? b('latest', '返回最新一轮', 'ArrowRight', 'primary')
         : `
      ${
        pending
          ? `<p>先单独追问待确认项，已命中的位置会保留上次结果。</p>${b('retry', '追问 ' + pending + ' 处', 'RefreshCw', 'primary')}
      ${!code ? b('repair', '预览补发片段', 'Files', 'soft') : ''}
      ${s.current?.pdf ? b('subset', '导出待确认页', 'Download', 'soft') : ''}`
          : `<p>可以换一组位置复查，或导出这次记录。</p>${next('again', s.current ? '再抽查一次' : '新建抽查')}`
      }
      ${b('edit', '检查本轮回复', 'PenLine', 'bare')}`
     }
     ${r.demo ? b('try', '亲自试一遍', 'MousePointerClick', 'soft') : ''}</section>
     ${note('命中说明这次答复与抽查内容相符，不能证明 AI 理解了整份资料。未命中也可能由格式、改写或拒答造成。')}
     ${r.demo ? note('本例使用虚构的市集资料和模拟回复，没有连接外部 AI。', 'Info') : ''}
     </aside></div>`
}
