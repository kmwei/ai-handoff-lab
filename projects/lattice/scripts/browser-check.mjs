import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { serve } from '../src/server.mjs'

const root = join(import.meta.dirname, '..')
const output = join(root, '.qa')
const port = Number(process.env.LATTICE_TEST_PORT || 0)
const errors = []

async function launchBrowser() {
  const failures = []
  for (const channel of [undefined, 'msedge', 'chrome']) {
    try {
      return await chromium.launch({ headless: true, channel })
    } catch (error) {
      failures.push(error)
    }
  }
  throw new AggregateError(failures, 'No browser found. Run npx playwright install chromium.')
}

async function openApp(browser, viewport, mobile = false, url = server.url) {
  const page = await browser.newPage({
    viewport, isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce',
  })
  page.setDefaultTimeout(6000)
  page.on('pageerror', error => errors.push(error.stack))
  page.on('console', msg => {
    if (msg.type() === 'error') errors.push(msg.text())
  })
  page.on('response', response => {
    if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`)
  })
  await page.goto(url)
  await page.waitForSelector('.node[data-node]')
  return page
}

async function snapshot(page, name) {
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: join(output, `${name}.png`), animations: 'disabled' })
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
  assert(overflow <= 1, `${name}: content overflows the viewport by ${overflow}px`)
}

async function download(page, action) {
  const [item] = await Promise.all([
    page.waitForEvent('download'),
    page.click(`#dialog [data-action="${action}"]`),
  ])
  return readFile(await item.path(), 'utf8')
}

async function choose(page, query) {
  await page.fill('#query', query)
  await page.press('#query', 'Enter')
  await page.waitForSelector('#query', { state: 'hidden' })
}

// A rendered line can still be clipped outside the reader by virtualization.
async function checkLine(page, expected) {
  const hit = page.locator('#source .hit')
  await hit.waitFor()
  assert.match(await hit.textContent(), expected)
  assert(await hit.evaluate(row => {
    const { top, bottom } = row.getBoundingClientRect()
    const reader = row.closest('dialog').getBoundingClientRect()
    return top >= reader.top && bottom <= reader.bottom && bottom <= innerHeight
  }), 'Highlighted source line must be visible without scrolling')
}

async function checkContextRoute(page) {
  assert(await page.isVisible('[data-view=route].on'))
  assert.deepEqual(await page.locator('.relations [data-file]').evaluateAll(rows => rows.map(r => r.dataset.file)),
    ['web/app.mjs', 'web/dialog.mjs', 'src/context.mjs'])
}

async function rulesCheck(page) {
  const trace = '[data-action=trace][data-from="web/app.mjs"][data-to="src/context.mjs"]'
  await page.click('[data-view=impact]')
  await page.click('.link-row button' + trace)
  await checkContextRoute(page)
  await page.click('[data-view=map]')
  await page.click('[data-side=issues]')
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.click('[data-action=rules]'),
  ])
  const deny = [{ name: 'Boundary', from: 'web/', to: 'src/context.mjs', transitive: true }]
  await chooser.setFiles({
    name: 'boundary.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ deny })),
  })
  await page.waitForSelector('#left ' + trace)
  assert.match(await page.textContent('#left'), /Boundary/)
  await page.reload()
  await page.waitForSelector('.node[data-node]')
  await page.click('[data-side=issues]')
  await page.click('#left ' + trace)
  await checkContextRoute(page)
  await snapshot(page, 'rules')
  await page.click('[data-action=unload]')
  assert.equal(await page.locator('#left [data-action=trace]').count(), 0)
  assert.doesNotMatch(await page.textContent('#left'), /Boundary/)
}

async function desktopCheck(page) {
  const click = selector => page.click(selector)
  const action = name => click(`[data-action="${name}"]`)
  const selected = () => page.getAttribute('#inspector h2', 'title')
  const close = () => page.keyboard.press('Escape')
  const count = await page.locator('.node').count()
  assert(count >= 10)
  const scale = () => page.textContent('#scale').then(parseFloat)
  const initial = await scale()
  await action('plus')
  assert(await scale() > initial)
  await action('minus')
  assert.equal(await scale(), initial)
  await action('reset')
  assert.equal(await scale(), 100)
  await action('fit')
  await click('.node[data-node="web/app.mjs"] .orb')
  assert.equal(await selected(), 'web/app.mjs')
  await click('[data-tab=out]')
  await click('.link-row:has([data-path="web/dialog.mjs"]) .jump')
  await checkLine(page, /dialog\.mjs/)
  await close()

  await click('#search')
  await page.fill('#query', 'missing.file.zzz')
  assert.equal(await page.locator('#matches button').count(), 0)
  await choose(page, 'analysis.mjs')
  assert.equal(await selected(), 'src/analysis.mjs')
  await click('[data-tab=in]')
  assert(await page.isVisible('.relations [data-path="web/app.mjs"]'))
  await click('[data-tab=sym]')
  await page.locator('.relations button', { hasText: 'impact' }).first().click()
  await checkLine(page, /impact/)
  await close()
  await page.keyboard.press('Control+k')
  await choose(page, '@shortestPath')
  await checkLine(page, /shortestPath/)
  await snapshot(page, 'source')
  await close()

  await action('context')
  const markdown = await page.textContent('.markdown')
  assert.match(markdown, /src\/analysis\.mjs/)
  assert.match(markdown, /test\/analysis\.test\.mjs/)
  assert.equal(await download(page, 'save-md'), markdown)
  await close()
  await action('export')
  const index = JSON.parse(await download(page, 'json'))
  assert(index.files.some(file => file.path === 'web/app.mjs'))
  assert(index.edges.some(edge => edge.from === 'web/app.mjs' && edge.to === 'web/dialog.mjs'))
  await action('export')
  assert.match(await download(page, 'dot'), /"web\/app\.mjs" -> "web\/dialog\.mjs"/)

  await click('[data-view=impact]')
  assert(await page.isVisible('.node[data-node="web/app.mjs"]'))
  assert.equal(await page.locator('.node').count(), 1 + await page.locator('.relations .row').count())
  await click('.file[data-path="web/app.mjs"]')
  await click('[data-view=route]')
  await choose(page, 'context.mjs')
  await checkContextRoute(page)
  await snapshot(page, 'route')
  await action('swap')
  assert.equal(await selected(), 'src/context.mjs')
  assert(await page.isVisible('.relations .empty'))
  await click('[data-view=map]')
  await action('prev')
  assert.equal(await selected(), 'web/app.mjs')
  await action('next')
  assert.equal(await selected(), 'src/context.mjs')

  await action('pin')
  await click('[data-side=issues]')
  assert(await page.isVisible('#left [data-path="src/analysis.mjs"]'))
  await click('[data-side=changes]')
  await action('save')
  assert(await page.isVisible('[data-action=forget]'))
  await page.reload()
  await page.waitForSelector('.node[data-node]')
  assert.equal(await selected(), 'src/context.mjs')
  assert(await page.isVisible('#left .row[data-path="src/context.mjs"]'))
  await click('[data-side=changes]')
  await action('forget')
  await action('yes')
  assert(await page.isVisible('.intro [data-action=save]'))
  await page.keyboard.press('f')
  assert(!await page.isVisible('#sidebar'))
  await close()
  assert(await page.isVisible('#sidebar'))
  const updated = page.waitForResponse(res => res.url().endsWith('/api/snapshot'))
  await action('refresh')
  assert((await updated).ok())
  await rulesCheck(page)
}

async function mobileCheck(page) {
  await page.tap('footer [data-action=sidebar]')
  await page.tap('.file[data-path="src/context.mjs"]')
  await page.tap('footer [data-action=inspector]')
  await page.waitForSelector('.show-right #inspector')
  assert.equal(await page.getAttribute('#inspector h2', 'title'), 'src/context.mjs')
  await snapshot(page, 'mobile-inspector')
  await page.tap('#inspector .detail [data-action=source]')
  await page.waitForSelector('#source .hit')
  await page.tap('#dialog [data-action=close]')
  await page.tap('#inspector [data-action=inspector]')
  await page.tap('#search')
  await choose(page, 'server.mjs')
  assert(await page.isVisible('.active[data-node="src/server.mjs"]'))
  await page.tap('#search')
  await choose(page, 'dialog.mjs')
  await page.tap('[data-view=route]')
  await choose(page, 'analysis.mjs')
  await snapshot(page, 'mobile-route')
}

// Exercise baseline comparisons with a real edit, isolated from the repository.
async function changeCheck(browser) {
  const dir = await mkdtemp(join(output, 'changes-'))
  const main = join(dir, 'main.ts')
  const lib = join(dir, 'lib.ts')
  let fixture, page
  try {
    await writeFile(main, "import './lib'")
    await writeFile(lib, 'export const value = 1')
    fixture = await serve(dir, 0, true, true)
    page = await openApp(browser, { width: 1280, height: 720 }, false, fixture.url)
    await page.click('[data-side=changes]')
    await page.click('[data-action=save]')
    await writeFile(lib, 'export const value = 2')
    if (!fixture.session.status().watching) await page.click('[data-action=refresh]')
    await page.waitForSelector('#left [data-path="lib.ts"]')
    assert(await page.isVisible('#left [data-path="main.ts"]'))
    await snapshot(page, 'changes')
    await page.click('[data-action=save]')
    await page.click('[data-action=yes]')
    assert.equal(await page.locator('#left [data-path]').count(), 0)
    await page.click('#project')
    await page.click('#dialog [data-action=stop]')
    await page.click('#dialog [data-action=yes]')
    await page.waitForSelector('body > #loading')
    assert.match(await page.textContent('#loading'), /已停止/)
    await assert.rejects(fetch(fixture.url, { signal: AbortSignal.timeout(2000) }),
      error => error.cause?.code === 'ECONNREFUSED')
  } finally {
    await page?.close()
    await fixture?.close()
    await Promise.allSettled([unlink(main), unlink(lib)])
    await rmdir(dir)
  }
}

await mkdir(output, { recursive: true })
const server = await serve(root, port)
let browser
try {
  browser = await launchBrowser()
  const desktop = await openApp(browser, { width: 1440, height: 900 })
  const mobile = await openApp(browser, { width: 390, height: 844 }, true)
  const laptop = await openApp(browser, { width: 1280, height: 720 })
  await snapshot(desktop, 'desktop')
  await snapshot(mobile, 'mobile')
  await snapshot(laptop, 'laptop')
  await laptop.close()
  await changeCheck(browser)
  await mobileCheck(mobile)
  await desktopCheck(desktop)
  assert.deepEqual(errors, [], 'Browser reported errors')
  console.log(`Browser checks passed. Screenshots in ${output}`)
} catch (error) {
  const pages = browser?.contexts().flatMap(context => context.pages()) ?? []
  await Promise.allSettled(pages.map((page, i) =>
    page.screenshot({ path: join(output, `error-${i}.png`), timeout: 2500 })))
  console.error(errors)
  throw error
} finally {
  await browser?.close()
  await server.close()
}
