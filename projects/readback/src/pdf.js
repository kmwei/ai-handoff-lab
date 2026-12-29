import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist/build/pdf.mjs'
import workerURL from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import cmaps from 'readback:cmaps'
import { bounds } from './session.js'
import {
  PDFDocument,
  PDFName,
  PDFArray,
  StandardFonts,
  rgb,
  pushGraphicsState,
  concatTransformationMatrix,
  popGraphicsState,
} from 'pdf-lib'

GlobalWorkerOptions.workerSrc = workerURL

const MAX_PAGES = 300
const MAX_SELECTED = 20
const MAX_RESEND_IMAGES = 64 * 1024 ** 2
const MAX_PAGE_TEXT = 200_000
const MAX_PIXELS = 6_000_000
const pageLabel = (index) => `第 ${index + 1} 页`
const noop = () => {}

// Resolve library resources only from the packaged, immutable asset map.
// No filename from the PDF can become an external URL or a filesystem path.
class LocalResources {
  async fetch({ kind, filename }) {
    if (!['cMapUrl', 'wasmUrl', 'standardFontDataUrl'].includes(kind) || !Object.hasOwn(cmaps, filename))
      throw new Error('PDF 所需资源未打包')
    return Uint8Array.from(atob(cmaps[filename]), (c) => c.charCodeAt(0))
  }
}

function checkBytes(bytes) {
  if (!(bytes instanceof Uint8Array) || !bytes.length) throw new Error('PDF 内容为空或格式不正确。')
  if (bytes.byteLength > bounds.maxFile)
    throw new Error('PDF 超过 ' + bounds.maxFile / 1024 ** 2 + ' MiB，请先拆分文件。')
}

function checkPages(count) {
  if (!count) throw new Error('PDF 没有可读取的页面。')
  if (count > MAX_PAGES) throw new Error(`PDF 共 ${count} 页，最多支持 ${MAX_PAGES} 页，请先拆分。`)
}

function checkIndex(index, count) {
  if (!Number.isInteger(index) || index < 0 || index >= count) {
    throw new Error(`所选页码无效，PDF 共 ${count} 页。`)
  }
}

function selected(indices) {
  if (!Array.isArray(indices) || !indices.length) throw new Error('请至少选择一页。')
  if (indices.length > MAX_SELECTED) throw new Error(`一次最多选择 ${MAX_SELECTED} 页。`)
  if (new Set(indices).size !== indices.length) throw new Error('所选页码不能重复。')
  return [...indices]
}

function readError(error) {
  if (
    ['PasswordException', 'EncryptedPDFError'].includes(error?.name) ||
    /encrypted|password/i.test(error?.message)
  ) {
    return new Error('PDF 受密码或加密保护。请用有权打开的未加密副本重试。', { cause: error })
  }
  return new Error('无法读取 PDF。请检查文件是否完整，或重新导出为普通 PDF。', { cause: error })
}

async function readPdf(bytes) {
  checkBytes(bytes)
  let task, pdf
  try {
    task = getDocument({
      // PDF.js transfers this buffer to a worker. Keep the user's input intact.
      data: new Uint8Array(bytes),
      BinaryDataFactory: LocalResources,
      useWorkerFetch: false,
      useSystemFonts: true,
      useWasm: !!cmaps['jbig2.wasm'] && !!cmaps['openjpeg.wasm'],
      disableWorkerRendering: true,
      enableXfa: false,
      stopAtErrors: true,
      maxImageSize: 36_000_000,
      canvasMaxAreaInBytes: 64 * 1024 ** 2,
    })
    pdf = await task.promise
  } catch (e) {
    await task?.destroy().catch(noop)
    throw readError(e)
  }
  try {
    checkPages(pdf.numPages)
    if (pdf.isPureXfa) throw new Error('暂不支持动态 XFA 表单。请先另存为普通 PDF。')
    return pdf
  } catch (e) {
    await pdf.loadingTask.destroy()
    throw e
  }
}

// Keep PDF.js content order. Sorting by coordinates can mix columns and
// break rotated or vertical text. Stream chunks to bound retained page text.
async function pageText(page, limit) {
  if (limit <= 0) return { text: '', truncated: true }
  const reader = page.streamTextContent().getReader()
  const parts = []
  let remaining = limit
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return { text: parts.join('').trim(), truncated: false }
      for (const item of value.items) {
        if (typeof item.str !== 'string') continue
        const str = item.str + (item.hasEOL ? '\n' : '')
        if (str.length > remaining) {
          parts.push(str.slice(0, remaining))
          await reader.cancel(new Error('文字量超过上限')).catch(noop)
          return { text: parts.join('').trim(), truncated: true }
        }
        parts.push(str)
        remaining -= str.length
      }
    }
  } finally {
    reader.releaseLock()
  }
}

function canvasFor(width, height) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx) throw new Error('浏览器无法创建绘图画布。请关闭其他大文件后重试。')
  return { canvas, ctx }
}

function canvasBlob(canvas, type = 'image/png') {
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) => {
        if (blob?.type === type) resolve(blob)
        else reject(new Error('无法导出页面图片。'))
      },
      type,
      0.96,
    ),
  )
}

async function renderPage(pdf, index, maxWidth, type) {
  checkIndex(index, pdf.numPages)
  if (!Number.isFinite(maxWidth) || maxWidth < 1) throw new Error('预览宽度无效。')
  let page, canvas
  try {
    page = await pdf.getPage(index + 1)
    const { width, height } = page.getViewport({ scale: 1 })
    const scale = Math.min(
      Math.floor(maxWidth) / width,
      4096 / Math.max(width, height),
      Math.sqrt(MAX_PIXELS / (width * height)),
    )
    if (!Number.isFinite(scale) || Math.min(width, height) * scale < 1) {
      throw new Error('页面尺寸异常。')
    }
    const viewport = page.getViewport({ scale })
    const target = canvasFor(
      Math.max(1, Math.round(viewport.width)),
      Math.max(1, Math.round(viewport.height)),
    )
    canvas = target.canvas
    await page.render({ canvasContext: target.ctx, viewport, background: 'white' }).promise
    const blob = await canvasBlob(canvas, type)
    return { blob, width, height }
  } catch (e) {
    throw new Error(`${pageLabel(index)} 无法生成图片，请检查字体、图片编码或页面尺寸。`, { cause: e })
  } finally {
    if (canvas) canvas.width = canvas.height = 0
    page?.cleanup()
  }
}

function describePages(pages) {
  return '第 ' + pages.slice(0, 8).join('、') + (pages.length > 8 ? ` 等 ${pages.length}` : '') + ' 页'
}

export async function openPdf(bytes, progress = noop) {
  progress(0)
  const pdf = await readPdf(bytes)
  const units = [],
    warnings = [],
    empty = [],
    failed = [],
    truncated = []
  let left = bounds.maxChars
  let closing
  const close = () => (closing ??= pdf.loadingTask.destroy())
  try {
    for (let i = 0; i < pdf.numPages; i++) {
      let page,
        text = ''
      try {
        page = await pdf.getPage(i + 1)
        const result = await pageText(page, Math.min(MAX_PAGE_TEXT, left))
        text = result.text
        left -= text.length
        if (result.truncated) truncated.push(i + 1)
        else if (!text) empty.push(i + 1)
      } catch {
        failed.push(i + 1)
      } finally {
        page?.cleanup()
      }
      units.push({ label: pageLabel(i), text })
      progress((i + 1) / pdf.numPages)
    }
    if (failed.length) warnings.push(`${describePages(failed)} 文字读取失败，请查看原图。`)
    if (empty.length)
      warnings.push(`${describePages(empty)} 没有可提取的文字，可能是扫描件或空白页。可用图像码抽查。`)
    if (truncated.length)
      warnings.push(`${describePages(truncated)} 超过文字量限制，抽查只覆盖已提取的部分。`)
    const render = async (index, maxWidth = 1000) => {
      if (closing) throw new Error('PDF 已关闭，请重新打开。')
      return (await renderPage(pdf, index, maxWidth, 'image/png')).blob
    }
    return { units, warnings, render, close }
  } catch (e) {
    await close()
    throw e
  }
}

function newProbe(probes, index, channel) {
  // 32 characters, excluding ambiguous 0/O and 1/I. A fresh draw for each
  // channel means the image value cannot be inferred from the text value.
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let expected
  do {
    expected = Array.from(crypto.getRandomValues(new Uint8Array(6)), (n) => alphabet[n % 32]).join('')
  } while (probes.some((p) => p.expected === expected))
  const probe = {
    id: 'Q' + String(probes.length + 1).padStart(2, '0'),
    mode: 'code',
    channel,
    index,
    expected,
    label: pageLabel(index) + (channel === 'text' ? ' · 文字' : ' · 图像'),
    anchor: '',
    previous: '',
    excerpt: '',
  }
  probes.push(probe)
  return probe
}

async function imagePanel(doc, { id, expected }) {
  const { canvas, ctx } = canvasFor(1140, 200)
  try {
    ctx.scale(4, 4)
    ctx.fillStyle = '#e5edff'
    ctx.fillRect(0, 0, 285, 50)
    ctx.fillStyle = '#284889'
    ctx.font = 'bold 17px Arial, sans-serif'
    ctx.fillText(id, 17, 31)
    ctx.font = 'bold 25px Arial, sans-serif'
    ctx.fillText(expected, 80, 34)
    const png = await canvasBlob(canvas)
    return await doc.embedPng(await png.arrayBuffer())
  } finally {
    canvas.width = canvas.height = 0
  }
}

// Viewer bottom in unrotated PDF coordinates. Extend outwards, never scale
// existing page contents. The matrix rotates the strip back into view.
function stripGeometry(page) {
  const c = page.getCropBox(),
    m = page.getMediaBox()
  const x = Math.max(c.x, m.x),
    y = Math.max(c.y, m.y)
  const w = Math.min(c.x + c.width, m.x + m.width) - x
  const h = Math.min(c.y + c.height, m.y + m.height) - y
  const rotation = ((page.getRotation().angle % 360) + 360) % 360
  const s = (rotation % 180 ? h : w) / 600
  const b = 70 * s
  if (![x, y, w, h, s].every(Number.isFinite) || w <= 0 || h <= 0) {
    throw new Error('页面裁剪范围无效。')
  }
  switch (rotation) {
    case 0:
      return { box: [x, y - b, w, h + b], matrix: [s, 0, 0, s, x, y - b] }
    case 90:
      return { box: [x, y, w + b, h], matrix: [0, s, -s, 0, x + w + b, y] }
    case 180:
      return { box: [x, y, w, h + b], matrix: [-s, 0, 0, -s, x + w, y + h + b] }
    case 270:
      return { box: [x - b, y, w + b, h], matrix: [0, -s, s, 0, x - b, y + h] }
    default:
      throw new Error('无法识别页面旋转角度。')
  }
}

function stampPage(page, font, text, image) {
  const { box, matrix } = stripGeometry(page)
  page.setMediaBox(...box)
  page.setCropBox(...box)
  // PDF files may reuse a single /Contents array across several pages.
  // Clone it before pdf-lib normalizes the array or appends the new stream.
  const streams = page.node.Contents()
  if (streams instanceof PDFArray) page.node.set(PDFName.Contents, streams.clone())
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...matrix))
  page.drawRectangle({ x: 0, y: 0, width: 600, height: 70, color: rgb(1, 1, 1) })
  page.drawRectangle({ x: 10, y: 10, width: 285, height: 50, color: rgb(0.87, 0.96, 0.93) })
  const ink = rgb(0.04, 0.32, 0.27)
  page.drawText(text.id, { x: 27, y: 29, size: 17, font, color: ink })
  page.drawText(text.expected, { x: 82, y: 26, size: 24, font, color: ink })
  page.drawText('READBACK', { x: 230, y: 31, size: 10, font, color: ink })
  page.drawImage(image, { x: 305, y: 10, width: 285, height: 50 })
  page.pushOperators(popGraphicsState())
}

function pdfBlob(bytes) {
  return new Blob([bytes], { type: 'application/pdf' })
}

// The check copy preserves the full source PDF. Never use it as a subset.
export async function stampPdf(bytes, indices, progress = noop) {
  checkBytes(bytes)
  const pages = selected(indices)
  progress(0)
  let doc
  try {
    doc = await PDFDocument.load(new Uint8Array(bytes), { updateMetadata: false })
  } catch (e) {
    throw readError(e)
  }
  checkPages(doc.getPageCount())
  for (const index of pages) checkIndex(index, doc.getPageCount())
  const probes = []
  const font = await doc.embedFont(StandardFonts.HelveticaBold)
  for (const [i, index] of pages.entries()) {
    const text = newProbe(probes, index, 'text')
    const image = newProbe(probes, index, 'image')
    try {
      stampPage(doc.getPage(index), font, text, await imagePanel(doc, image))
    } catch (e) {
      throw new Error(`${pageLabel(index)} 无法添加核对条，请先导出为普通 PDF。`, { cause: e })
    }
    progress((i + 1) / (pages.length + 1))
  }
  const blob = pdfBlob(await doc.save({ updateFieldAppearances: false }))
  progress(1)
  return { blob, probes }
}

// Build a new document solely from visible page pixels. copyPages can carry
// embedded files, hidden layers or indirectly referenced unselected pages.
export async function subsetPdf(bytes, indices, progress = noop) {
  const pages = selected(indices)
  progress(0)
  const pdf = await readPdf(bytes)
  try {
    for (const index of pages) checkIndex(index, pdf.numPages)
    const out = await PDFDocument.create()
    const font = await out.embedFont(StandardFonts.HelveticaBold)
    let used = 0
    for (const [i, index] of pages.entries()) {
      const { blob, width, height } = await renderPage(pdf, index, 1800, 'image/jpeg')
      used += blob.size
      if (used > MAX_RESEND_IMAGES) throw new Error('补发图片总量超过 64 MiB，请分批导出。')
      const image = await out.embedJpg(await blob.arrayBuffer())
      const w = Math.min(600, (14_000 * width) / height),
        h = (height / width) * w
      const page = out.addPage([Math.max(w, 180), h + 32])
      page.drawImage(image, { x: 0, y: 32, width: w, height: h })
      page.drawText(`ORIGINAL PAGE ${index + 1}`, {
        x: 16,
        y: 10,
        size: 12,
        font,
        color: rgb(0.04, 0.32, 0.27),
      })
      progress((i + 1) / (pages.length + 1))
    }
    const blob = pdfBlob(await out.save())
    progress(1)
    return blob
  } finally {
    await pdf.loadingTask.destroy()
  }
}
