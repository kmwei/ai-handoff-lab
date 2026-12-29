'use strict'
const token = $('meta[name=session]').content
const composer = $('#composer'),
  info = $('#info')
let config = {},
  active = null,
  selected = null,
  mode = 'pair',
  visualMode = 'pair',
  trial = null,
  working = false,
  version = 0,
  toastTimer
const assetUrls = new Map()
all('[data-icon]').forEach((node) => (node.outerHTML = icon(node.dataset.icon)))
function toast(msg) {
  $('#toast').textContent = msg
  $('#toast').classList.add('on')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => $('#toast').classList.remove('on'), 4200)
}
async function api(path, data = null, blob = false) {
  const response = await fetch('/api/' + path, {
    headers: { 'X-EditProof': token },
    method: data ? 'POST' : 'GET',
    body: data,
  })
  if (!response.ok) {
    let problem
    try {
      problem = (await response.json()).error
    } catch {}
    throw new Error(problem || '服务不可用，请刷新或重新启动')
  }
  return blob ? response.blob() : response.json()
}
function createUrl(name) {
  if (!active || !Object.hasOwn(active.assets, name)) throw new Error('报告不含该证据')
  if (!assetUrls.has(name))
    assetUrls.set(
      name,
      api('runs/' + active.id + '/image/' + encodeURIComponent(name), null, true).then((data) =>
        URL.createObjectURL(data),
      ),
    )
  return assetUrls.get(name)
}
function release() {
  for (const url of assetUrls.values()) url.then((u) => URL.revokeObjectURL(u)).catch(() => {})
  assetUrls.clear()
}
function showList() {
  const filter = $('#search').value.trim().toLowerCase()
  const list = (config.reports || []).filter((r) =>
    (r.title + r.scope_name + r.verdict.title).toLowerCase().includes(filter),
  )
  $('#runs').innerHTML =
    list
      .map(
        (r) =>
          `<button class="run ${r.id === selected ? 'selected' : ''}" data-key="${esc(r.id)}">${tick(r.verdict.status)}<div><b>${esc(r.title)}</b><small>${esc(r.scope_name)}　${when(r.created).slice(5)}</small></div></button>`,
      )
      .join('') || '<p class="minor">暂无匹配记录</p>'
}
async function showReport(key) {
  const id = ++version
  let data
  if (key) data = await api('runs/' + key)
  if (id !== version) return
  release()
  selected = key
  active = data
  visualMode = 'pair'
  showList()
  $('#download').disabled = !data
  if (!data) {
    $('#report').innerHTML =
      `<div class="empty"><img src="/mark.svg" alt="" width="54"><h1>开始第一次剪映验收</h1><p>使用两次导出核对字幕、画面和音轨。也可以先用六秒校准片体验检测。</p><div class="row">${button('trial', '剪映复测向导', 'film', 'primary')}${button('demo', '运行校准片', 'wave')}</div></div>`
    return
  }
  history.replaceState(null, '', '#' + key)
  $('#report').innerHTML = reportHTML(data, visualMode)
  $('main').scrollTop = 0
  await fillImages()
}
async function fillImages() {
  await Promise.all(
    all('[data-asset]').map(async (img) => {
      img.src = await createUrl(img.dataset.asset)
    }),
  )
}
async function reload(key) {
  config = await api('runs')
  $('#stop').hidden = !config.can_stop
  const desired = key || selected || location.hash.slice(1)
  await showReport(config.reports.find((r) => r.id === desired)?.id || config.reports[0]?.id)
  if (config.active && !working) watch(config.active)
}
function modal(title, html) {
  info.innerHTML = `<div class="between title"><h2>${esc(title)}</h2>${closeButton()}</div><section>${html}</section>`
  if (!info.open) info.showModal()
}
function keyField(name, label, value = '', type = 'text', extra = '') {
  return `<label>${esc(label)}<input name="${name}" type="${type}" value="${esc(value)}" ${extra}></label>`
}
const timeInput = (n, l, v) => keyField(n, l, v, 'number', 'min="0" step="0.001" required')
const titleField = keyField(
  'title',
  '报告名称',
  '',
  'text',
  'placeholder="可选，使用本地名称方便查找" maxlength="90"',
)
function oldNew() {
  return `<div class="duo">${keyField('old', '原字幕', '', 'text', 'required placeholder="例：PRICE 120" maxlength="200"')}${keyField('new', '目标字幕', '', 'text', 'required placeholder="例：PRICE 980" maxlength="200"')}</div>`
}
function fileField(name, label, srt = false) {
  return `<label class="file-drop">${icon('upload', 21)}<b>${label}</b><input type="file" name="${name}" required accept="${srt ? '.srt' : '.mp4,.mov,.m4v'}"><span>${srt ? 'UTF-8 · SRT' : 'MP4 / MOV / M4V'}</span></label>`
}
function planFields() {
  return `<div class="duo">${timeInput('start', '字幕开始（秒）', 2.2)}${timeInput('end', '字幕结束（秒）', 3.8)}</div>${oldNew()}`
}
function regionInputs() {
  return `<div class="four">${['左', '上', '右', '下'].map((label, i) => keyField('xyuv'[i], label + ' (%)', [0, 55, 100, 100][i], 'number', 'min="0" max="100" step=".1" required')).join('')}</div>`
}
function drawTrial() {
  if (!trial) {
    return `<p>在剪映里按步骤操作，EditProof 记录现场结果，并自动核对两次导出。</p>${keyField('version', '剪映实际版本号', '', 'text', 'placeholder="例如 11.4.2" required maxlength="32"')}<label class="check"><input type="checkbox" id="custom" value="yes" name="custom">验收我的剪映工程副本</label>
    <div id="customPlan">${hint('默认生成六秒无字幕原片与独立 SRT。请在剪映中新建测试工程，保留原有草稿。')}</div>`
  }
  const steps = trial.titles
    .map(
      (title, i) =>
        `<div class="step ${i === trial.steps.length ? 'current' : ''}">${trial.steps[i] ? tick(trial.steps[i].status) : '<i>' + (i + 1) + '</i>'}${esc(title)}</div>`,
    )
    .join('')
  return `<div class="between"><b>${esc(trial.project)}</b>${button('restart', '另开一次', '', 'text')}</div>
    <div class="folder"><code>${esc(trial.folder)}</code>${button('copy', '复制路径', 'copy')}</div>
    <div class="steps">${steps}</div>${
      trial.current
        ? `<p class="instruction">${esc(trial.instruction)}</p><label>实际结果<select name="status" required><option value="" selected disabled>请按实际操作选择</option><option value="pass">已亲自确认这一步成功</option><option value="fail">这一步失败</option><option value="unknown">无法确认，结束本次记录</option></select></label>${keyField('note', '现场备注', '', 'text', 'maxlength="280" placeholder="可选，避免填写敏感信息"')}<label>局部截图（可选，PNG）<input name="photo" type="file" accept="image/png"><span class="minor">仅截取相关区域，图片将保存在本机并随报告导出。</span></label>`
        : hint(
            trial.complete
              ? '步骤记录完毕，将检查导出指纹、字幕和时序。'
              : '步骤未完整通过，将保存已观察到的结果。',
          )
    }`
}
async function openMode(next) {
  if (typeof disposeRegion === 'function') disposeRegion()
  mode = next
  all('[data-mode]').forEach((b) => b.classList.toggle('selected', b.dataset.mode === mode))
  $('#request .error').textContent = ''
  const submit = $('#submit')
  submit.disabled = false
  submit.textContent = '开始验收'
  let html = ''
  if (mode === 'pair') {
    html = `<div class="duo">${fileField('before', 'A　修改前')}${fileField('after', 'B　重开后导出')}</div>
      <p>两份视频合计小于 1 GiB，只在本机处理。报告保留证据截图。</p>
      <label class="check"><input type="checkbox" id="srt">从两份 SRT 提取修改时段和文字</label>
      <div id="plan">${planFields()}</div><details class="roi"><summary>框选字幕区域 · 默认画面下方 45%</summary>
      ${regionInputs()}<div id="region"></div></details>${titleField}`
  } else if (mode === 'trial') {
    const key = localStorage.getItem('editproof-trial')
    if (key && !trial) {
      try {
        trial = await api('trials/' + key)
      } catch {
        localStorage.removeItem('editproof-trial')
      }
      if (mode !== next) return
    }
    html = drawTrial()
    submit.textContent = !trial ? '生成测试素材' : trial.current ? '记录这一步' : '生成报告'
  } else if (mode === 'draft') {
    submit.disabled = true
    html = `<p>仅在选择后只读检查项目。对不透明的草稿正文保留「未验证」，不尝试解密。可通过成片对比或复测向导继续。</p>${config.drafts ? button('discover', '读取本机草稿列表', 'list') : hint('未设置草稿目录，启动时可通过 --draft-root 指定剪映草稿根目录。')}<div id="drafts"></div>`
  } else {
    html = `<p>用六秒合成对照验证检测器。视频包含三段动画和三个短促的校准音，不会启动剪映。</p>
      <label class="choice"><input type="radio" name="preset" value="positive" checked><span><b>校准片 · 预期改动</b><p>2.2 至 3.8 秒内，PRICE 120 改成 PRICE 980。</p></span></label>
      <label class="choice"><input type="radio" name="preset" value="negative"><span><b>漏改对照 · 故意不改</b><p>两份画面保留原价，预期报告检出异常。</p></span></label>
      ${hint('合成测试通过只能说明检测器识别出预设变化。')}`
    submit.textContent = '运行自检'
  }
  $('#fields').innerHTML = html
  if (mode === 'pair' && typeof mountRegion === 'function') mountRegion()
  if (!composer.open) composer.showModal()
  composer.scrollTop = 0
}
async function discover() {
  const { drafts } = await api('drafts', new FormData())
  if (!$('#drafts')) return
  if (!drafts.length) {
    $('#drafts').innerHTML = hint('这个目录中没有找到可识别的草稿。')
    return
  }
  const choices = drafts.map((d) => `<option value="${esc(d.id)}">${esc(d.name)}</option>`).join('')
  $('#drafts').innerHTML =
    `<label>选择原稿<select name="draft" required><option value="">请选择</option>${choices}</select></label><label>修改后草稿（可选）<select name="second"><option value="">仅预检原稿</option>${choices}</select></label><div id="diff"></div>${titleField}`
  $('#submit').disabled = false
}
async function watch(job) {
  if (working) return
  working = true
  $('#progress').hidden = false
  try {
    for (;;) {
      const data = await api('job/' + job)
      $('#progress span').textContent = data.message
      $('#progress progress').value = data.percent
      if (data.state === 'done') {
        await reload(data.report)
        if (active?.native?.project && active.native.project === trial?.project) {
          trial = null
          localStorage.removeItem('editproof-trial')
        }
        break
      }
      if (data.state === 'error') throw new Error(data.message)
      await new Promise((resolve) => setTimeout(resolve, 650))
    }
  } catch (error) {
    toast(error.message)
  } finally {
    working = false
    $('#progress').hidden = true
  }
}
async function execute(data) {
  if (working) throw new Error('已有任务正在运行')
  const { job } = await api('run', data)
  composer.close()
  watch(job)
}
$('#request').onsubmit = async (event) => {
  event.preventDefault()
  const submit = $('#submit')
  const data = new FormData(event.target)
  submit.disabled = true
  const prior = submit.textContent
  submit.textContent = '处理中…'
  try {
    if (mode === 'trial') {
      if (!trial || trial.current) {
        if (trial) {
          data.set('step', trial.current)
          data.set('witnessed', 'yes')
        }
        trial = await api(trial ? 'trials/' + trial.id : 'trials', data)
        localStorage.setItem('editproof-trial', trial.id)
        return await openMode('trial')
      }
      data.set('id', trial.id)
    }
    data.set(
      'mode',
      mode === 'draft' && data.get('second') ? 'draft-diff' : mode === 'self' ? data.get('preset') : mode,
    )
    await execute(data)
  } catch (err) {
    $('#request .error').textContent = err.message
  } finally {
    if (submit.textContent === '处理中…') submit.textContent = prior
    submit.disabled = false
  }
}
$('#fields').onchange = (e) => {
  const input = e.target
  if (input.id === 'custom') {
    $('#customPlan').innerHTML = input.checked
      ? `${planFields()}<details class="roi"><summary>字幕区域 · 默认下方 45%</summary>${regionInputs()}</details>${hint('请先在剪映中复制草稿，只在副本操作。原文和目标文字会保存在本机测试目录，导出的报告保留画面和备注。')}`
      : hint('在独立工程中导入六秒测试视频与 SRT，保留原稿。')
    $('#submit').textContent = input.checked ? '创建副本验收记录' : '生成测试素材'
  }
  if (input.type === 'file')
    input.parentNode.querySelector('span').textContent = input.files[0]?.name || '选择文件'
  if (input.id === 'srt')
    $('#plan').innerHTML = input.checked
      ? `<div class="duo">${fileField('srt_a', '原始 SRT', true)}${fileField('srt_b', '新 SRT', true)}</div>`
      : planFields()
  if (input.name === 'second') $('#diff').innerHTML = input.value ? oldNew() : ''
}
$('#search').oninput = showList
async function handle(b) {
  const d = b.dataset
  if (d.key) {
    document.body.classList.remove('mobile')
    return showReport(d.key)
  }
  if (d.mode) return openMode(d.mode)
  if (d.visual) {
    visualMode = d.visual
    $('.images').outerHTML = visual(active, visualMode)
    return fillImages()
  }
  if (d.image) {
    const url = await createUrl(d.image)
    modal('证据帧', `<img class="zoom" alt="证据大图" src="${esc(url)}">`)
    return
  }
  switch (d.do) {
    case 'menu':
      document.body.classList.toggle('mobile')
      return
    case 'close':
      b.closest('dialog').close()
      return
    case 'refresh':
      await reload()
      toast('记录已刷新')
      return
    case 'new':
      return openMode('pair')
    case 'trial':
      return openMode('trial')
    case 'restart':
      trial = null
      localStorage.removeItem('editproof-trial')
      return openMode('trial')
    case 'copy':
      await navigator.clipboard.writeText(trial.folder)
      b.textContent = '已复制'
      return
    case 'discover':
      return discover()
    case 'demo': {
      const data = new FormData()
      data.set('mode', 'positive')
      return execute(data)
    }
    case 'download': {
      if (!active) return
      const key = active.id
      const url = URL.createObjectURL(await api('runs/' + key + '/download', null, true))
      const a = document.createElement('a')
      a.href = url
      a.download = 'EditProof-' + key + '.zip'
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 15000)
      toast('证据包包含画面与现场备注，分享前请核对')
      return
    }
    case 'audit':
      modal(
        '核验证据包',
        `<p>选择 EditProof 导出的 ZIP 文件，核对图片指纹、逐项结论和离线网页。仅在本机读取，不解压到磁盘。请使用与生成报告时相同的软件版本。</p><label>证据包<input id="zipfile" type="file" accept=".zip"></label><p id="audit-result" role="status"></p><div class="end">${button('check-zip', '开始核验', 'check', 'primary')}</div>`,
      )
      return
    case 'check-zip': {
      const result = $('#audit-result')
      const file = $('#zipfile').files[0]
      if (!file) {
        result.textContent = '请先选择证据包'
        return
      }
      const form = new FormData()
      form.set('evidence', file)
      b.disabled = true
      result.textContent = '核验中…'
      try {
        const report = await api('audit', form)
        result.className = 'pass'
        result.textContent = `核对了 ${report.images} 张图片。包内验收结论为「${report.verdict}」。${report.message}`
      } catch (err) {
        result.className = 'fail'
        result.textContent = err.message
      } finally {
        b.disabled = false
      }
      return
    }
    case 'help':
      modal(
        '如何判断验收结果',
        `<h3>四种证据，分别判定</h3><p>成片对比核对两次导出。原生复测需要操作员确认剪映里的修改、保存和重开，再校验导出物。草稿预检只检查可读结构。检测器自检使用合成片。</p><h3>先试哪一步？</h3><p>先运行一次「故意不改」自检，确认能抓到错误。再用独立测试工程运行复测向导。请勿用原始客户工程进行破坏性测试。</p><h3>哪些情况需要人工判断？</h3><p>无音轨、OCR 无法确认、草稿不可读、抽样不足都会保留提示。预览和抽检不能证明每个像素、每项编辑都能正常工作。</p><h3>本地数据</h3><p>视频对比上传的临时副本在任务结束后清理。报告、校准素材和向导工程记录保留在本机。证据包中可能含敏感画面。</p>`,
      )
      return
    case 'stop':
      modal(
        '停止本地服务？',
        `<p>已有报告保留在本机。所有连接此端口的页面将断开。</p><div class="end">${button('close', '取消')}${button('confirm-stop', '停止服务', '', 'primary')}</div>`,
      )
      return
    case 'confirm-stop':
      await api('stop', new FormData())
      info.close()
      document.body.innerHTML =
        '<main class="empty"><h2>本地服务已停止</h2><p>双击 Start-EditProof.cmd 可以重新启动。</p></main>'
      return
  }
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('button,[data-do]')
  if (!b || (b.type === 'submit' && b.closest('form'))) return
  handle(b).catch((err) => {
    if (composer.open) $('#request .error').textContent = err.message
    else toast(err.message)
  })
})
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') document.body.classList.remove('mobile')
})
composer.onclose = () => {
  if (typeof disposeRegion === 'function') disposeRegion()
  document.body.classList.remove('mobile')
}
reload().catch((err) => toast(err.message))
