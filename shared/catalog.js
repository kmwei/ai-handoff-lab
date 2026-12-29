export const groups = ['文字与表格', '方案与规则', '日常安排', '照片与视频']
export const apps = [
  ['row-relay', 0, 'TableProperties', 'mint'],
  ['order-mirror', 1, 'ArrowLeftRight', 'blue'],
  ['frame-vote', 3, 'Images', 'rose'],
  ['time-weave', 2, 'CalendarClock', 'gold'],
  ['quote-window', 0, 'TextQuote', 'blue'],
  ['step-supply', 1, 'Workflow', 'mint'],
  ['subtitle-loom', 3, 'Captions', 'gold'],
  ['pack-math', 2, 'PackageCheck', 'rose'],
  ['cutoff-lab', 1, 'SlidersHorizontal', 'blue'],
  ['fold-line', 0, 'PanelTopClose', 'mint'],
].map(([id, group, icon, hue], n) => ({ id, group, icon, hue, num: String(n + 1).padStart(2, '0') }))
export const escape = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (k) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[k]
  )
export function validate(app) {
  const requireValue = (test, key) => {
    if (!test) throw Error('Invalid ' + app.id + ' ' + key)
  }
  requireValue(
    apps.some((x) => x.id === app.id),
    'id'
  )
  for (const key of ['name', 'en', 'description', 'tagline']) requireValue(app[key]?.trim(), key)
  for (const key of ['demo', 'evaluate', 'prepare']) requireValue(typeof app[key] === 'function', key)
  requireValue(
    app.fields.length > 0 && new Set(app.fields.map((f) => f.key)).size === app.fields.length,
    'fields'
  )
  for (const f of app.fields) {
    requireValue(/^[a-z]\w*$/i.test(f.key) && f.label, 'field key')
    requireValue(['text', 'number', 'checkbox', 'select', 'files', 'textarea'].includes(f.type), f.key)
  }
  return app
}
