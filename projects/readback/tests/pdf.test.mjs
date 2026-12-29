import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { workerPlugin } from '../tools/worker.mjs'

const cwd = fileURLToPath(new URL('..', import.meta.url))
const bundle = await build({
  stdin: {
    resolveDir: cwd,
    contents: `
      import * as PDF from './src/pdf.js'
      import {PDFDocument, PDFName, degrees, rgb} from 'pdf-lib'
      import {unzlibSync} from 'fflate'
      window.pdfChecks = (${pdfChecks.toString()})
    `,
  },
  bundle: true,
  platform: 'browser',
  target: 'es2022',
  minify: true,
  format: 'esm',
  write: false,
  plugins: [workerPlugin],
})

test('PDF worker, Chinese CMaps and scan decoders bundled for offline use', () => {
  const code = bundle.outputFiles[0].text
  for (const name of ['Adobe-GB1-UCS2.bcmap', 'jbig2.wasm', 'openjpeg.wasm', 'createObjectURL']) {
    assert.ok(code.includes(name), name)
  }
})

test('Offline PDF extraction, stamping, rotation, raster isolation and selective resend', (t) => {
  const python = process.env.PYTHON || 'python'
  const ready = spawnSync(
    python,
    [
      '-c',
      [
        'from playwright.sync_api import sync_playwright',
        'import reportlab',
        'from pathlib import Path',
        'p = sync_playwright().start()',
        'assert Path(p.chromium.executable_path).exists()',
        'p.stop()',
      ].join('\n'),
    ],
    { cwd },
  )
  if (ready.status !== 0) return t.skip('Install Python playwright, its Chromium binary and reportlab')
  const check = spawnSync(python, ['tools/pdf-check.py'], {
    cwd,
    input: bundle.outputFiles[0].contents,
    timeout: 90_000,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    encoding: 'utf-8',
  })
  assert.equal(check.status, 0, check.stderr || check.error?.message)
  assert.deepEqual(JSON.parse(check.stdout), { pages: 7, probes: 10, subset: 2 })
})

// Executed as part of the hashed ES module in an offline file:// browser.
async function pdfChecks(chinese, encrypted, jpeg2000) {
  const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
  const blobBytes = async (b) => new Uint8Array(await b.arrayBuffer())
  const check = (condition, reason) => {
    if (!condition) throw new Error(reason)
  }
  const rejects = async (fn, pattern) => {
    try {
      await fn()
    } catch (error) {
      check(pattern.test(error.message), 'wrong error: ' + error.message)
      return
    }
    throw new Error('missing validation: ' + pattern)
  }
  const progress = (values) =>
    check(
      values[0] === 0 &&
        values.at(-1) === 1 &&
        values.every((v, i) => v >= 0 && v <= 1 && (!i || v >= values[i - 1])),
      'bad progress',
    )

  async function pixels(blob) {
    check(blob.type === 'image/png', 'preview MIME')
    const image = await createImageBitmap(blob)
    const { width, height } = image
    const c = document.createElement('canvas')
    c.width = width
    c.height = height
    const ctx = c.getContext('2d')
    ctx.drawImage(image, 0, 0)
    image.close()
    return { width, height, data: ctx.getImageData(0, 0, width, height).data }
  }

  const doc = await PDFDocument.create()
  for (const angle of [0, 90, 180, 270]) {
    const page = doc.addPage([530, 350])
    page.setCropBox(24, 18, 480, 300)
    page.setRotation(degrees(angle))
    page.drawRectangle({ x: 24, y: 18, width: 480, height: 300, color: rgb(0.95, 0.8, 0.5) })
    page.drawRectangle({ x: 24, y: 18, width: 160, height: 120, color: rgb(0.2, 0.3, 0.6) })
    page.drawText('SOURCE ' + angle, { x: 180, y: 170, size: 23 })
    page.drawText('HIDDEN SOURCE TEXT', { x: 140, y: 80, size: 12, opacity: 0 })
  }
  // Include a real image-only page, a CMap-based page and an unselected page.
  const scan = document.createElement('canvas')
  scan.width = 480
  scan.height = 300
  const scanContext = scan.getContext('2d')
  scanContext.fillStyle = '#cb4433'
  scanContext.fillRect(0, 0, 480, 300)
  const image = await doc.embedPng(scan.toDataURL())
  doc.addPage([480, 300]).drawImage(image, { x: 0, y: 0 })
  const [extra] = await doc.copyPages(await PDFDocument.load(bytes(chinese)), [0])
  doc.addPage(extra)
  doc.addPage([480, 300]).drawText('UNSELECTED CONFIDENTIAL PAGE', { x: 10, y: 240 })
  await doc.attach(new TextEncoder().encode('SECRET ATTACHMENT'), 'secret.txt')
  doc.setTitle('SENSITIVE TITLE')
  const raw = await doc.save()
  const copy = raw.slice()
  const readProgress = []
  const original = await PDF.openPdf(raw, (n) => readProgress.push(n))
  progress(readProgress)
  check(original.units.length === 7 && original.units[0].label === '第 1 页', 'page labels')
  check(original.units[4].text === '' && original.warnings.join('').includes('扫描'), 'scan detection')
  const zh = original.units[5].text
  check(/原始合同.*核验证据.*报价金额为九百元/s.test(zh), 'Chinese CMap: ' + zh)
  check(original.units[0].text.includes('HIDDEN'), 'hidden text fixture')
  const selected = [0, 1, 2, 3, 4]
  const stampProgress = []
  const { blob, probes } = await PDF.stampPdf(raw, selected, (n) => stampProgress.push(n))
  progress(stampProgress)
  check(blob.type === 'application/pdf' && probes.length === 10, 'stamp result')
  check(new Set(probes.map((p) => p.expected)).size === 10, 'distinct codes')
  const stampedBytes = await blobBytes(blob)
  const stamped = await PDF.openPdf(stampedBytes)
  check(stamped.units.length === 7 && stamped.units[5].text === zh, 'full copy')
  const allText = stamped.units.map((u) => u.text).join('\n')
  for (const [i, probe] of probes.entries()) {
    const { id, mode, expected, channel, index } = probe
    check(
      id === 'Q' + String(i + 1).padStart(2, '0') &&
        mode === 'code' &&
        channel === (i % 2 ? 'image' : 'text') &&
        index === Math.floor(i / 2) &&
        /^[A-Z2-9]{6}$/.test(expected),
      'invalid probe',
    )
    const text = stamped.units[index].text
    if (channel === 'text')
      check(
        text.includes('READBACK') && text.includes(id) && text.includes(expected),
        'missing text probe: ' + text,
      )
    else check(!allText.includes(id) && !allText.includes(expected), 'image leaked into text')
  }
  const stampedDoc = await PDFDocument.load(stampedBytes)
  for (const index of selected) {
    const before = await pixels(await original.render(index, 1200))
    const after = await pixels(await stamped.render(index, 1200))
    check(before.width === after.width && after.height - before.height === 140, 'strip geometry')
    let delta = 0
    for (let i = 0; i < before.data.length; i++) delta += Math.abs(before.data[i] - after.data[i])
    check(delta / before.data.length < 0.3, 'body changed on page ' + index)
    const dark = [0, 0]
    for (let i = before.data.length; i < after.data.length; i += 4) {
      if (after.data[i] < 100) dark[Number((i / 4) % 1200 >= 600)]++
    }
    check(
      dark.every((n) => n > 900),
      'strip not visible in both channels: ' + dark,
    )
    // Check the actual raster object against a freshly typeset expected code,
    // independently of PDF text extraction, metadata and probe IDs.
    const xObjects = stampedDoc.getPage(index).node.Resources().lookup(PDFName.of('XObject'))
    const raster = xObjects
      .values()
      .map((ref) => stampedDoc.context.lookup(ref))
      .find((obj) => obj.dict.lookup(PDFName.of('Width'))?.asNumber() === 1140)
    const rgbPixels = unzlibSync(raster.getContents())
    const expected = document.createElement('canvas')
    expected.width = 1140
    expected.height = 200
    const ctx = expected.getContext('2d', { alpha: false })
    ctx.fillStyle = '#e5edff'
    ctx.fillRect(0, 0, 1140, 200)
    ctx.fillStyle = '#284889'
    ctx.font = 'bold 100px Arial, sans-serif'
    ctx.fillText(probes[index * 2 + 1].expected, 320, 136)
    const reference = ctx.getImageData(0, 0, 1140, 200).data
    let diff = 0
    for (let p = 0; p < 1140 * 200; p++) {
      if (p % 1140 >= 290) diff += Math.abs(reference[p * 4] - rgbPixels[p * 3])
    }
    check(diff / (850 * 200) < 0.1, 'wrong raster code on page ' + index + ': ' + diff)
  }
  const subsetProgress = []
  const out = await PDF.subsetPdf(raw, [4, 1], (n) => subsetProgress.push(n))
  progress(subsetProgress)
  check(out.type === 'application/pdf', 'resend MIME')
  const clean = await blobBytes(out)
  const cleanDoc = await PDFDocument.load(clean)
  check(!cleanDoc.catalog.get(PDFName.of('Names')) && !cleanDoc.getTitle(), 'attachment or title leaked')
  const subset = await PDF.openPdf(clean)
  check(
    subset.units.map((u) => u.text).join('|') === 'ORIGINAL PAGE 5|ORIGINAL PAGE 2',
    'extra data in resend',
  )
  const first = await pixels(await subset.render(0, 600))
  const second = await pixels(await subset.render(1, 600))
  check(first.data[0] > 180 && first.data[1] < 100 && second.height > first.height, 'resend order')
  check(copy.length === raw.length && copy.every((v, i) => v === raw[i]), 'input was modified or detached')

  // Two logical pages can reference the same /Contents array. A stamp on
  // one of them must stay on that page, including after serialization.
  const shared = await PDFDocument.create()
  const a = shared.addPage([240, 320])
  a.drawText('REUSED', { x: 24, y: 180 })
  const b = shared.addPage([240, 320])
  const ref = shared.context.register(a.node.Contents())
  a.node.set(PDFName.Contents, ref)
  b.node.set(PDFName.Contents, ref)
  b.node.set(PDFName.Resources, a.node.Resources())
  const marked = await PDF.stampPdf(await shared.save(), [1])
  const sharedCopy = await PDF.openPdf(await blobBytes(marked.blob))
  check(
    sharedCopy.units[0].text === 'REUSED' && sharedCopy.units[1].text.includes(marked.probes[0].expected),
    'stamp leaked through shared content',
  )
  await sharedCopy.close()

  const zhCopy = await PDF.stampPdf(bytes(chinese), [0])
  const zhRead = await PDF.openPdf(await blobBytes(zhCopy.blob))
  check(
    zhRead.units[0].text.includes('原始合同') && zhRead.units[0].text.includes(zhCopy.probes[0].expected),
    'Chinese stamped copy lost body or code',
  )
  await zhRead.close()

  if (jpeg2000) {
    // A JPEG2000 scan requires PDF.js to load OpenJPEG WASM from our
    // in-memory asset map. Unsupported decoders otherwise yield blank pages.
    const scanDoc = await PDFDocument.create()
    const page = scanDoc.addPage([80, 60])
    const ctx = scanDoc.context
    const image = ctx.stream(bytes(jpeg2000), {
      Type: 'XObject',
      Subtype: 'Image',
      Width: 80,
      Height: 60,
      ColorSpace: 'DeviceRGB',
      BitsPerComponent: 8,
      Filter: 'JPXDecode',
    })
    const name = page.node.newXObject('TestImage', ctx.register(image))
    page.node.addContentStream(ctx.register(ctx.stream('q 80 0 0 60 0 0 cm ' + name + ' Do Q')))
    const scanRead = await PDF.openPdf(await scanDoc.save())
    const scan = await pixels(await scanRead.render(0, 80))
    check(Math.abs(scan.data[0] - 187) < 4 && Math.abs(scan.data[1] - 51) < 4, 'JPEG2000 scan missing')
    await scanRead.close()
  }

  await rejects(() => original.render(-1), /页码/)
  await rejects(() => PDF.stampPdf(raw, [7]), /页码/)
  await rejects(() => PDF.stampPdf(raw, [0, 0]), /重复/)
  await rejects(() => PDF.subsetPdf(raw, []), /至少/)
  await rejects(() => PDF.subsetPdf(raw, Array(21).fill(0)), /20/)
  await rejects(() => PDF.openPdf(bytes(encrypted)), /密码/)
  await rejects(() => PDF.openPdf(new Uint8Array([0, 1, 2])), /无法读取/)
  const big = await PDFDocument.create()
  for (let i = 0; i < 301; i++) big.addPage()
  const large = await big.save()
  await rejects(() => PDF.openPdf(large), /300/)
  await rejects(() => PDF.stampPdf(large, [0]), /300/)
  await Promise.all([stamped.close(), original.close(), subset.close()])
  await original.close()
  await rejects(() => original.render(0), /关闭/)
  return { pages: original.units.length, probes: probes.length, subset: subset.units.length }
}
