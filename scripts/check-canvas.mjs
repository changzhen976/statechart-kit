/**
 * 真实浏览器画布回归：用 Vite 构建 fixture，再用 Playwright Chromium 驱动。
 *
 * 覆盖 happy-dom 测不到的行为：
 * - 原生 <scxml-view> 的 frame 填充、zoom/pan/fit；
 * - 状态/转移/空白点击选中与拖拽阈值；
 * - tooltip、方向切换、仿真生命周期、Explorer 覆盖层。
 *
 * 本地：
 *   PLAYWRIGHT_BROWSERS_PATH="$PWD/.tmp/playwright-browsers" npm run check:canvas
 * CI：
 *   npx playwright install --with-deps chromium && npm run check:canvas
 */
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { extname, join, normalize, resolve, sep } from 'node:path'
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'

// 本机 Playwright 浏览器可能装在 .tmp（默认 cache 只读）；CI 使用默认路径。
if (!process.env.PLAYWRIGHT_BROWSERS_PATH && existsSync(resolve('.tmp/playwright-browsers'))) {
  process.env.PLAYWRIGHT_BROWSERS_PATH = resolve('.tmp/playwright-browsers')
}

const { chromium } = await import('playwright')
const root = resolve('test/canvas-app')
const outDir = resolve('.tmp/canvas-app-dist')
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.map': 'application/json',
}

let pass = 0
let fail = 0
function assert(ok, message) {
  if (ok) {
    pass++
    console.log('  OK', message)
  } else {
    fail++
    console.error('  FAIL:', message)
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function buildFixture() {
  await build({
    root,
    base: './',
    logLevel: 'warn',
    plugins: [
      vue({
        template: {
          compilerOptions: {
            isCustomElement: (tag) => tag === 'scxml-view' || tag === 'scxml-explorer',
          },
        },
      }),
    ],
    build: { outDir, emptyOutDir: true, minify: 'esbuild' },
  })
}

async function serve() {
  const server = createServer(async (req, res) => {
    const pathname = new URL(req.url || '/', 'http://localhost').pathname
    const rel = normalize(pathname === '/' ? '/index.html' : pathname).replace(/^([/\\])+/, '')
    const file = join(outDir, rel)
    if (!file.startsWith(`${outDir}${sep}`) && file !== outDir) {
      res.writeHead(404).end('not found')
      return
    }
    try {
      const body = await readFile(file)
      res.writeHead(200, { 'Content-Type': mime[extname(file)] || 'application/octet-stream' })
      res.end(body)
    } catch {
      res.writeHead(404).end('not found')
    }
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no server address')
  return { server, url: `http://127.0.0.1:${address.port}/` }
}

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
let server
try {
  await buildFixture()
  const served = await serve()
  server = served.server

  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  const pageErrors = []
  const consoleErrors = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })

  await page.goto(served.url, { waitUntil: 'load' })
  await page.locator('scxml-view').waitFor()
  await page.locator('scxml-view .box').first().waitFor()
  await page.locator('scxml-view [part~="edge-label"]').first().waitFor()
  await sleep(300)

  const viewAttrs = await page.evaluate(() => {
    const v = document.querySelector('scxml-view')
    return {
      trusted: v?.hasAttribute('trusted') ?? false,
      eventForms: v?.getAttribute('event-forms'),
    }
  })
  assert(viewAttrs.trusted, 'scxml-view 使用 trusted 编辑预览')
  assert(viewAttrs.eventForms === 'off', '编辑态 event-forms=off')
  const defaultHelp = await page.evaluate(() => {
    const help = document.querySelector('scxml-view')?.shadowRoot?.querySelector('[part~="help"]')
    return help ? getComputedStyle(help).display : null
  })
  assert(defaultHelp === 'none', '默认 features.nativeStateHelp=false 隐藏 help')

  const canvasBox = await page.locator('scxml-view .canvas').boundingBox()
  assert(!!canvasBox && canvasBox.height > 300, '原生 canvas 填满编辑器高度')

  const read = () =>
    page.evaluate(() => {
      const v = document.querySelector('scxml-view')
      const d = v?.shadowRoot?.querySelector('.diagram')
      const e = window.__mounted?.editor
      return {
        state: e?.selectedState?.id ?? null,
        transition: e?.selectedTransition?.id ?? null,
        running: e?.sim?.running ?? false,
        direction: v?.direction,
        zoom: v?.zoom,
        pan: d?.dataset.pan,
        hasSession: !!v?.session,
      }
    })

  await page.locator('scxml-view .box[data-state="idle"]').click()
  await sleep(150)
  assert((await read()).state === 'idle', '点击状态选中 idle')

  const startLabel = page.locator('scxml-view [part~="edge-label"]').filter({ hasText: 'start' }).first()
  const startBox = await startLabel.boundingBox()
  if (!startBox) throw new Error('start label has no box')
  await page.mouse.click(startBox.x + startBox.width / 2, startBox.y + startBox.height / 2)
  await sleep(150)
  assert((await read()).transition === 't-start', '点击条件标签选中 t-start')

  await page.mouse.click(canvasBox.x + canvasBox.width * 0.85, canvasBox.y + canvasBox.height * 0.85)
  await sleep(150)
  assert((await read()).state === null && (await read()).transition === null, '点击空白取消选中')

  const beforePan = await read()
  await page.mouse.move(canvasBox.x + canvasBox.width * 0.75, canvasBox.y + canvasBox.height * 0.75)
  await page.mouse.down()
  await page.mouse.move(canvasBox.x + canvasBox.width * 0.75 + 80, canvasBox.y + canvasBox.height * 0.75 + 40)
  await page.mouse.up()
  await sleep(250)
  const afterPan = await read()
  assert(afterPan.pan !== beforePan.pan, '拖拽背景改变原生 pan')

  const zoomBefore = (await read()).zoom
  await page.mouse.move(canvasBox.x + canvasBox.width / 2, canvasBox.y + canvasBox.height / 2)
  await page.keyboard.down('Control')
  await page.mouse.wheel(0, -240)
  await page.keyboard.up('Control')
  await sleep(250)
  const zoomAfter = (await read()).zoom
  assert(typeof zoomAfter === 'number' && zoomAfter > zoomBefore, 'Ctrl+滚轮改变原生 zoom')

  await page.evaluate(() => {
    document.querySelector('scxml-view').zoom = null
  })
  await sleep(250)
  const fitted = await read()
  assert(fitted.pan === '0 0' && typeof fitted.zoom === 'number', 'zoom=null 回到自动 fit')

  // autostart=false 时标签不是可点击按钮；用合成 pointerover 驱动 tooltip controller 的定位与显示。
  await page.evaluate(() => {
    const label = document.querySelector('scxml-view').shadowRoot.querySelector('[part~="edge-label"]')
    label.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, composed: true }))
  })
  await page.waitForSelector('.sce-label-tooltip:not([hidden])', { timeout: 2000 })
  const tipText = await page.locator('.sce-label-tooltip').textContent()
  assert((tipText ?? '').includes('n >= 0'), '条件 tooltip 显示完整条件')
  await page.mouse.move(10, 10)

  await page.getByRole('button', { name: '纵向' }).click()
  await sleep(700)
  assert((await read()).direction === 'down', '切换到纵向')
  await page.getByRole('button', { name: '横向' }).click()
  await sleep(700)
  assert((await read()).direction === 'right', '切回横向')

  await page.evaluate(async () => {
    await window.__mounted.editor.run()
  })
  await sleep(700)
  const running = await read()
  assert(running.running && running.hasSession, '仿真启动并附加会话')
  await page.evaluate(() => {
    window.__mounted.editor.runner.send('start')
  })
  await sleep(250)
  const active = await page.evaluate(() => window.__mounted.editor.runner.sessionOrNull?.configuration?.map((s) => s.id))
  assert(Array.isArray(active) && active.includes('run'), '仿真事件进入 run')
  await page.evaluate(async () => {
    await window.__mounted.editor.stopSim()
  })
  await sleep(500)
  assert(!(await read()).running, '仿真停止')

  await page.getByRole('button', { name: 'Explorer' }).click()
  await page.waitForSelector('scxml-explorer', { timeout: 3000 })
  const explorer = page.locator('scxml-explorer')
  assert(await explorer.count() === 1, 'Explorer 覆盖层打开')
  assert(await page.evaluate(() => !!document.querySelector('scxml-explorer')?.shadowRoot), 'Explorer 已升级')

  // per-feature 开关：nativeStateHelp 显示 help；canvasEventForms 只在仿真态启用。
  const featurePage = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  const featureErrors = []
  featurePage.on('pageerror', (err) => featureErrors.push(err.message))
  await featurePage.goto(`${served.url}?nativeHelp=1&eventForms=1`, { waitUntil: 'load' })
  await featurePage.locator('scxml-view .box').first().waitFor()
  await sleep(200)
  const featureState = await featurePage.evaluate(() => {
    const view = document.querySelector('scxml-view')
    const help = view?.shadowRoot?.querySelector('[part~="help"]')
    return {
      help: help ? getComputedStyle(help).display : null,
      forms: view?.getAttribute('event-forms'),
    }
  })
  assert(featureState.help !== 'none', 'features.nativeStateHelp=true 显示 help')
  assert(featureState.forms === 'off', '编辑态即使开启开关也保持 event-forms=off')
  await featurePage.locator('scxml-view [data-state="idle"] [part~="help"]').click()
  await featurePage.waitForFunction(() => {
    const pop = document.querySelector('scxml-view')?.shadowRoot?.querySelector('.help-popover')
    return !!pop && !pop.hidden && (pop.textContent ?? '').includes('等待启动的说明')
  }, null, { timeout: 3000 })
  const helpText = await featurePage.locator('scxml-view .help-popover').textContent()
  assert((helpText ?? '').includes('等待启动的说明'), 'help 气泡显示状态的 description')
  await featurePage.evaluate(async () => {
    await window.__mounted.editor.run()
  })
  await featurePage.waitForFunction(
    () => document.querySelector('scxml-view')?.getAttribute('event-forms') === 'auto',
    null,
    { timeout: 3000 },
  )
  assert(await featurePage.evaluate(() => document.querySelector('scxml-view')?.getAttribute('event-forms')) === 'auto', 'canvasEventForms=true 仿真态使用 event-forms=auto')
  await featurePage.evaluate(async () => { await window.__mounted.editor.stopSim() })
  await featurePage.close()
  if (featureErrors.length) {
    fail++
    console.error('  FAIL: feature page errors:', featureErrors)
  } else {
    pass++
    console.log('  OK feature 开关页面无 pageerror')
  }

  if (pageErrors.length) {
    fail++
    console.error('  FAIL: page errors:', pageErrors)
  } else {
    pass++
    console.log('  OK 无 pageerror')
  }
  if (consoleErrors.length) {
    fail++
    console.error('  FAIL: console errors:', consoleErrors)
  } else {
    pass++
    console.log('  OK 无 console error')
  }

  console.log(`\ncheck:canvas ${pass} 通过 / ${fail} 失败`)
  if (fail) process.exitCode = 1
} catch (err) {
  console.error('check:canvas crashed:', err)
  process.exitCode = 1
} finally {
  await browser.close()
  if (server) server.close()
}
