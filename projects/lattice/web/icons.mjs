const shapes = {
  search: 'M21 21l-5-5M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0',
  folder: 'M2 7V5a1 1 0 0 1 1-1h6l3 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2Z',
  down: 'm6 9 6 6 6-6',
  right: 'm9 6 6 6-6 6',
  left: 'm15 6-6 6 6 6',
  refresh: 'M21 10a9 9 0 0 0-16-4L3 9m0-6v6h6m-6 5a9 9 0 0 0 16 4l2-3m0 6v-6h-6',
  help: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M9 9a3 3 0 1 1 4 3c-1 .4-1 1-1 2m0 3h.01',
  download: 'M12 3v12m-5-5 5 5 5-5M3 15v4a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-4',
  network:
    'M9 5a3 3 0 1 1 6 0 3 3 0 1 1-6 0M2 18a3 3 0 1 1 6 0 3 3 0 1 1-6 0M16 18a3 3 0 1 1 6 0 3 3 0 1 1-6 0M10 8l-4 7M14 8l4 7M8 18h8',
  waves:
    'M9 12a3 3 0 1 1 6 0 3 3 0 1 1-6 0M7 7a7 7 0 0 0 0 10M17 7a7 7 0 0 1 0 10M4 4a11 11 0 0 0 0 16M20 4a11 11 0 0 1 0 16',
  route:
    'M2 18a3 3 0 1 1 6 0 3 3 0 1 1-6 0M16 6a3 3 0 1 1 6 0 3 3 0 1 1-6 0M8 18h10a3 3 0 0 0 0-6H6a3 3 0 0 1 0-6h10',
  expand: 'M9 3H3v6m12-6h6v6M3 15v6h6m6 0h6v-6',
  fit: 'M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3m8 0h3a2 2 0 0 0 2-2v-3M9 9h6v6H9Z',
  plus: 'M5 12h14M12 5v14',
  minus: 'M5 12h14',
  x: 'M6 6l12 12M18 6 6 18',
  panel: 'M3 4h18v16H3ZM9 4v16',
  rightpanel: 'M3 4h18v16H3ZM15 4v16',
  copy: 'M9 9h12v12H9ZM15 6V3H3v12h3',
  code: 'm7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  swap: 'M3 7h17l-4-4m5 14H4l4 4',
  pin: 'M9 3h6v6l4 4v2H5v-2l4-4ZM12 15v7',
  check: 'm4 13 5 5L20 6',
  collapse: 'm7 8 5-5 5 5m-10 8 5 5 5-5',
  star: 'm12 3 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1Z',
  file: 'M5 3h9l5 5v13H5ZM14 3v6h5M8 13h8M8 17h6',
  info: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 11v6m0-10h.01',
  spark: 'm10 4 2 7 7 2-7 2-2 7-2-7-7-2 7-2ZM19 2v6m-3-3h6',
  clock: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 6v6l4 2',
  box: 'm12 2 9 5v10l-9 5-9-5V7Zm0 20V12l9-5M3 7l9 5M8 5l9 5',
}
export const icon = (name, size = 16) =>
  '<svg width="' +
  size +
  '" height="' +
  size +
  '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' +
  shapes[name] +
  '"/></svg>'
export function icons() {
  for (const node of document.querySelectorAll('[data-icon]')) node.outerHTML = icon(node.dataset.icon)
  for (const button of document.querySelectorAll('button[title]'))
    button.setAttribute('aria-label', button.title)
}
export const badge = (path) =>
  /\.[cm]?tsx?$/i.test(path) ? '<i class="lang ts">TS</i>' : '<i class="lang">JS</i>'
