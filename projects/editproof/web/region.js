'use strict'

// The form's four percentages are the only persisted state. The preview never
// uploads a video, appends a form field or substitutes its own clock for the plan.
;(() => {
  let cleanup
  const clamp = (n, lower, upper) => Math.min(upper, Math.max(lower, n))
  const rounded = (n) => Math.round(n * 10) / 10

  window.disposeRegion = () => {
    cleanup?.()
    cleanup = null
  }

  window.mountRegion = () => {
    window.disposeRegion()
    const host = document.querySelector('#region')
    if (!host) return
    const details = host.closest('details')
    const form = host.closest('form')
    const input = (name) => form.elements.namedItem(name)
    const coords = Array.from('xyuv', input)
    const file = (name) => input(name)?.files[0]
    const abort = new AbortController()
    const listen = (el, event, handler) => el.addEventListener(event, handler, { signal: abort.signal })
    let source = 'before',
      url,
      video,
      currentFile,
      drag,
      midTime = null,
      revision = 0

    host.innerHTML = `
      <div class="rp-head">
        <div class="rp-versions" role="group" aria-label="选择预览视频">
          <button type="button" data-source="before">A 修改前</button>
          <button type="button" data-source="after">B 修改后</button>
        </div>
        <button type="button" data-rp="reset">恢复默认</button>
      </div>
      <p class="rp-note" role="status"></p>
      <div class="rp-preview" hidden>
        <div class="rp-frame">
          <div class="rp-stage">
            <div class="rp-box">
              <i data-grip="nw"></i><i data-grip="ne"></i>
              <i data-grip="sw"></i><i data-grip="se"></i>
              <span data-grip="move" title="移动选框">
                <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M3 12h18m-4-4 4 4-4 4M7 8l-4 4 4 4M12 3v18M8 7l4-4 4 4M8 17l4 4 4-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>
                </svg>
              </span>
            </div>
          </div>
        </div>
        <div class="rp-controls">
          <button type="button" data-rp="play">播放</button>
          <input type="range" min="0" step="0.01" value="0" max="1" aria-label="预览位置（秒）">
          <span class="rp-time"></span>
          <button type="button" data-rp="seek">回到中点</button>
        </div>
        <p class="rp-guide">拖动画面重新框选，拖角点缩放，拖十字移动。请覆盖两版字幕及阴影。</p>
      </div>`
    const find = (selector) => host.querySelector(selector)
    const note = find('.rp-note'),
      preview = find('.rp-preview')
    const stage = find('.rp-stage'),
      box = find('.rp-box')
    const play = find('[data-rp=play]'),
      jump = find('[data-rp=seek]')
    const slider = find('input[type=range]'),
      clock = find('.rp-time')
    const versions = Array.from(host.querySelectorAll('[data-source]'))

    function readBox() {
      return coords.map((el) => el.valueAsNumber)
    }
    function paint() {
      const [x, y, u, v] = readBox()
      const valid = x >= 0 && y >= 0 && u <= 100 && v <= 100 && u - x >= 0.99999 && v - y >= 0.99999
      box.hidden = !valid
      if (valid) {
        Object.assign(box.style, {
          left: x + '%',
          top: y + '%',
          width: u - x + '%',
          height: v - y + '%',
        })
        box.classList.toggle('rp-low', y < 8)
      }
    }
    function setBox(rect) {
      coords.forEach((el, i) => {
        el.value = Number.isFinite(rect[i]) ? String(rounded(clamp(rect[i], 0, 100))) : ''
      })
      paint()
    }
    function message(text) {
      note.textContent = text
      note.hidden = !text
    }
    function syncClock() {
      if (!video) return
      slider.value = video.currentTime
      clock.textContent = video.currentTime.toFixed(2) + ' s'
      play.textContent = video.paused ? '播放' : '暂停'
    }
    function seek(seconds) {
      if (!video || video.readyState < 1 || !Number.isFinite(seconds)) return
      video.pause()
      video.currentTime = clamp(seconds, 0, video.duration)
      syncClock()
    }
    function cue() {
      if (!video || video.readyState < 1) return
      jump.disabled = midTime === null || midTime >= video.duration
      if (jump.disabled) {
        message(
          midTime === null ? '暂无有效时段，请拖动进度条定位。' : '目标中点超过视频时长，请核对时间。',
        )
      } else {
        message('')
        seek(midTime)
      }
    }
    // A convenience preview for conventional SRT files. The backend remains
    // authoritative and parses the full subtitle format when the job runs.
    async function updateTime() {
      const serial = ++revision
      let time = null
      if (input('start') && input('end')) {
        const a = input('start').valueAsNumber,
          b = input('end').valueAsNumber
        if (a >= 0 && b > a) time = (a + b) / 2
      } else if (file('srt_a') && file('srt_b') && details.open) {
        const parse = async (f) => {
          if (f.size > 2000000) return []
          const text = (await f.text()).trim().replaceAll('\r', '')
          return text.split(/\n\s*\n/).map((block) => {
            const [, range, ...lines] = block.split('\n')
            const times = [...(range || '').matchAll(/(\d+):(\d\d):(\d\d)[,.](\d{3})/g)]
            const points = times.map(
              (m) => Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000,
            )
            return { range, text: lines.join('\n'), mid: (points[0] + points[1]) / 2 }
          })
        }
        try {
          const [a, b] = await Promise.all([parse(file('srt_a')), parse(file('srt_b'))])
          if (a.length === b.length && a.every((c, i) => c.range === b[i].range)) {
            const changed = a.filter((c, i) => c.text !== b[i].text)
            if (changed.length === 1 && Number.isFinite(changed[0].mid)) time = changed[0].mid
          }
        } catch {
          /* Manual seeking remains available for unsupported files. */
        }
      }
      if (revision !== serial) return
      midTime = time
      cue()
    }

    function release() {
      drag = null
      preview.hidden = true
      const old = video
      video = null
      currentFile = null
      if (old) {
        old.pause()
        old.removeAttribute('src')
        old.load()
        old.remove()
      }
      if (url) URL.revokeObjectURL(url)
      url = null
    }
    function load() {
      if (!details.open) {
        release()
        return
      }
      if (!file(source)) source = file('before') ? 'before' : 'after'
      const next = file(source)
      for (const button of versions) {
        button.disabled = !file(button.dataset.source)
        button.setAttribute('aria-pressed', String(!!next && button.dataset.source === source))
      }
      if (next && next === currentFile) return
      release()
      if (!next) {
        message('选择修改前或修改后的视频，即可在本机预览并框选字幕。')
        return
      }
      currentFile = next
      message('正在读取本地画面…')
      const player = document.createElement('video')
      video = player
      player.muted = true
      player.playsInline = true
      player.preload = 'auto'
      player.disablePictureInPicture = true
      stage.prepend(player)
      function unavailable() {
        if (video !== player) return
        release()
        message('浏览器无法预览此视频，请用上方百分比设置字幕区域。')
      }
      player.onerror = unavailable
      player.onloadedmetadata = () => {
        if (video !== player) return
        const { videoWidth: w, videoHeight: h, duration } = player
        if (!w || !h || !Number.isFinite(duration) || duration <= 0) return unavailable()
        slider.max = String(duration)
        stage.style.aspectRatio = w + ' / ' + h
        stage.style.maxWidth = (42 * w) / h + 'dvh'
        preview.hidden = false
        syncClock()
        paint()
        cue()
      }
      player.ontimeupdate =
        player.onplay =
        player.onpause =
        player.onseeked =
          () => {
            if (video === player) syncClock()
          }
      url = URL.createObjectURL(next)
      player.src = url
    }

    function point(event) {
      const r = stage.getBoundingClientRect()
      return [
        clamp(((event.clientX - r.left) * 100) / r.width, 0, 100),
        clamp(((event.clientY - r.top) * 100) / r.height, 0, 100),
      ]
    }
    function move(event) {
      if (event.pointerId !== drag?.id) return
      const [x, y] = point(event)
      const { left, top, mode, initial } = drag
      const [a, b, c, d] = initial
      if (mode === 'move') {
        const dx = clamp(x - left, -a, 100 - c),
          dy = clamp(y - top, -b, 100 - d)
        setBox([a + dx, b + dy, c + dx, d + dy])
      } else if (mode) {
        // Preserve the grab offset so touching a large corner handle does not
        // cause a jump when the user's fingertip is slightly inside the box.
        setBox([
          mode.includes('w') ? Math.min(a + x - left, c - 1.1) : a,
          mode.includes('n') ? Math.min(b + y - top, d - 1.1) : b,
          mode.includes('e') ? Math.max(c + x - left, a + 1.1) : c,
          mode.includes('s') ? Math.max(d + y - top, b + 1.1) : d,
        ])
      } else if (Math.abs(x - left) >= 1.1 && Math.abs(y - top) >= 1.1) {
        setBox([Math.min(x, left), Math.min(y, top), Math.max(x, left), Math.max(y, top)])
      }
    }
    listen(stage, 'pointerdown', (event) => {
      if (drag || event.button !== 0 || !event.isPrimary) return
      event.preventDefault()
      video?.pause()
      const [left, top] = point(event)
      drag = {
        left,
        top,
        id: event.pointerId,
        initial: readBox(),
        mode: event.target.closest('[data-grip]')?.dataset.grip,
      }
      stage.setPointerCapture(event.pointerId)
    })
    listen(stage, 'pointermove', move)
    listen(stage, 'pointerup', (event) => {
      if (drag?.id !== event.pointerId) return
      move(event)
      drag = null
    })
    listen(stage, 'pointercancel', (event) => {
      if (drag?.id !== event.pointerId) return
      setBox(drag.initial)
      drag = null
    })
    listen(stage, 'lostpointercapture', (event) => {
      if (drag?.id === event.pointerId) drag = null
    })
    listen(find('[data-rp=reset]'), 'click', () => setBox([0, 55, 100, 100]))
    for (const button of versions)
      listen(button, 'click', () => {
        source = button.dataset.source
        load()
      })
    listen(play, 'click', async () => {
      const player = video
      if (!player) return
      if (!player.paused) return player.pause()
      try {
        await player.play()
      } catch (error) {
        if (video === player && error.name !== 'AbortError') message('无法播放，请拖动进度条定位。')
      }
    })
    listen(slider, 'input', () => seek(slider.valueAsNumber))
    listen(jump, 'click', () => seek(midTime))
    listen(form, 'input', (event) => {
      if (coords.includes(event.target)) paint()
      if (['start', 'end'].includes(event.target.name)) updateTime()
    })
    listen(form, 'change', (event) => {
      const { name, id } = event.target
      if (['before', 'after'].includes(name)) {
        if (!currentFile || source === name) source = name
        load()
      }
      if (id === 'srt' || ['srt_a', 'srt_b'].includes(name)) updateTime()
    })
    listen(details, 'toggle', () => {
      updateTime()
      load()
    })
    cleanup = () => {
      revision++
      abort.abort()
      release()
      host.replaceChildren()
    }
    updateTime()
    load()
  }
})()
