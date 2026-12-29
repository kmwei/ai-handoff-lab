import { layout, neighborhood, curve } from './layout.mjs'
import { folder, escape as esc } from './model.mjs'

export function network(container, onSelect, onOpen) {
  let scene,
    model,
    view,
    selected,
    world,
    scale = 1,
    x = 0,
    y = 0,
    drag,
    previous,
    resizeTimer,
    filter = ''
  const scaleBtn = document.querySelector('#scale')
  function paint() {
    if (!world) return
    world.setAttribute('transform', `translate(${x} ${y}) scale(${scale})`)
    scaleBtn.textContent = Math.round(scale * 100) + '%'
    container.style.backgroundPosition = `${x}px ${y}px`
  }
  function fit() {
    if (!scene?.nodes.length || !container.clientWidth) return
    const { nodes } = scene
    const minX = Math.min(...nodes.map((n) => n.x - n.width / 2))
    const maxX = Math.max(...nodes.map((n) => n.x + n.width / 2))
    const minY = Math.min(...nodes.map((n) => n.y - 32))
    const maxY = Math.max(...nodes.map((n) => n.y + 52))
    const w = container.clientWidth,
      h = container.clientHeight
    const top = view === 'route' ? 146 : 100
    scale = Math.max(0.1, Math.min(1.34, (w - 44) / (maxX - minX), (h - top - 78) / (maxY - minY)))
    x = (w - (minX + maxX) * scale) / 2
    y = (h + top - 78 - (minY + maxY) * scale) / 2
    paint()
  }
  function zoom(factor, px = container.clientWidth / 2, py = container.clientHeight / 2) {
    const next = Math.min(4, Math.max(0.08, scale * factor))
    x = px - ((px - x) * next) / scale
    y = py - ((py - y) * next) / scale
    scale = next
    paint()
  }
  function reveal(path) {
    const n = scene?.byPath.get(path)
    if (!n) return
    const cx = x + n.x * scale,
      cy = y + n.y * scale
    const w = container.clientWidth,
      h = container.clientHeight
    if (cx < 60 || cx > w - 60 || cy < 105 || cy > h - 80 || scale < 0.55) {
      scale = Math.max(0.85, scale)
      x = w / 2 - n.x * scale
      y = h / 2 - n.y * scale
      paint()
    }
  }
  function draw() {
    const { nodes, edges } = scene
    const defs = ['base', 'lit', 'back']
      .map(
        (id) =>
          `<marker id="${id}" viewBox="0 0 8 8" markerWidth="7" markerHeight="7" refX="7" refY="4" orient="auto" markerUnits="userSpaceOnUse"><path fill="${{ base: '#55616c', lit: '#c0f879', back: '#83bbf9' }[id]}" d="M0 0L8 4 0 8 1.5 4Z"/></marker>`
      )
      .join('')
    const lines = edges
      .map(([a, b]) => {
        const kind =
          (view === 'route' && scene.route) || selected === a.path
            ? 'lit'
            : selected === b.path
              ? 'back'
              : 'base'
        return `<path class="edge ${kind}" d="${curve(a, b)}" marker-end="url(#${kind})"/>`
      })
      .join('')
    const points = nodes
      .map((n) => {
        const active = n.path === selected
        const shade = filter && folder(n.path) !== filter
        const color = active ? '#c0f879' : model.palette.get(folder(n.path))
        const labelY = n.r + 20
        return `<g role="button" aria-label="${esc(n.path)}" tabindex="0" class="node${active ? ' active' : ''}${shade ? ' muted' : ''}" data-node="${esc(n.path)}" style="color:${color}" transform="translate(${n.x},${n.y})">
        <title>${esc(n.path)} · ${model.graph.incoming.get(n.path).length} 个引用</title>
        <circle r="${n.r + 14}" fill="transparent"/>
        <circle class="halo" r="${n.r + 6}"/>
        <circle class="orb" r="${n.r}"/>
        <circle r="${n.r * 0.48}" fill="currentColor"/>
        <rect x="${-n.width / 2}" y="${labelY - 13}" width="${n.width}" height="19" rx="5" class="plate"/>
        <text y="${labelY}" text-anchor="middle">${esc(n.label)}</text></g>`
      })
      .join('')
    container.innerHTML = `<svg width="100%" height="100%" aria-label="文件依赖关系"><defs>${defs}</defs><g class="world">${lines}${points}</g></svg>`
    world = container.querySelector('.world')
    paint()
  }
  function render(next, mode, path, list) {
    let reset = model !== next || view !== mode || mode !== 'map' || !scene?.byPath.has(path)
    model = next
    view = mode
    selected = path
    const total = list?.length ?? model.files.size
    if (reset) {
      filter = ''
      const aspect = Math.min(
        2.4,
        Math.max(0.48, (container.clientWidth - 50) / Math.max(240, container.clientHeight - 178))
      )
      const cap = container.clientWidth < 500 ? 10 : 110
      const paths = list
        ? list.slice(0, 110)
        : neighborhood(model.graph, model.files.size > cap ? path : model.graph.hubs[0], cap)
      scene = layout(paths, model.graph, mode === 'route' && !list ? 'map' : mode, aspect)
      scene.route = mode === 'route' && !!list
      fit()
    }
    draw()
    if (!reset) reveal(path)
    return Math.max(0, total - scene.nodes.length)
  }

  container.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault()
      const bounds = container.getBoundingClientRect()
      zoom(
        Math.exp(-Math.max(-150, Math.min(150, e.deltaY)) * 0.0016),
        e.clientX - bounds.left,
        e.clientY - bounds.top
      )
    },
    { passive: false }
  )
  container.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.dataset.node) onSelect(e.target.dataset.node)
  })
  const touches = new Map()
  const fingers = () =>
    Math.hypot(
      ...['clientX', 'clientY'].map((k) => [...touches.values()][0][k] - [...touches.values()][1][k])
    )
  container.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !world) return
    container.setPointerCapture(e.pointerId)
    touches.set(e.pointerId, e)
    if (touches.size > 1) {
      drag = null
      return
    }
    const path = e.target.closest('[data-node]')?.dataset.node
    const n = scene.byPath.get(path)
    drag = { path, n, x: e.clientX, y: e.clientY, u: n?.x ?? x, v: n?.y ?? y }
  })
  container.addEventListener('pointermove', (e) => {
    if (!touches.has(e.pointerId)) return
    if (touches.size === 2) {
      const d = fingers()
      touches.set(e.pointerId, e)
      if (d > 0) zoom(fingers() / d)
      return
    }
    if (!drag) return
    const dx = e.clientX - drag.x,
      dy = e.clientY - drag.y
    if (!drag.moved && Math.hypot(dx, dy) < 4) return
    drag.moved = true
    if (!drag.n) {
      x = drag.u + dx
      y = drag.v + dy
      paint()
      return
    }
    drag.n.x = drag.u + dx / scale
    drag.n.y = drag.v + dy / scale
    draw()
  })
  container.addEventListener('pointerup', (e) => {
    touches.delete(e.pointerId)
    const click = drag?.path && !drag.moved && drag.path
    drag = null
    if (!click) return
    if (previous?.path === click && performance.now() - previous.time < 370) {
      previous = null
      onOpen(click)
    } else {
      previous = { path: click, time: performance.now() }
      onSelect(click)
    }
  })
  container.addEventListener('pointercancel', (e) => {
    touches.delete(e.pointerId)
    drag = null
  })
  new ResizeObserver(() => {
    clearTimeout(resizeTimer)
    resizeTimer = setTimeout(fit, 70)
  }).observe(container)
  return {
    render,
    fit,
    zoom,
    reset: () => zoom(1 / scale),
    highlight(dir) {
      filter = dir
      if (scene) draw()
    },
  }
}
