/**
 * Layout / visual geometry regression for `<scxml-view>` (scxmljs 0.6.x).
 *
 * Builds test/layout-app against the installed @tinyactors/scxmljs and asserts
 * DOM geometry invariants on a fixed corpus. This is a release hard gate
 * (`verify:release`), not a pixel screenshot comparison.
 *
 * KIT-002 (parallel directly containing history) is intentionally not in the
 * corpus: it is a known upstream limitation and must not be flipped into a
 * "passing" assertion.
 *
 * Box classes: `container` is an expanded compound/parallel, `leaf` covers
 * atomic/final/history. History boxes participate in all box checks. A final or
 * history edge may enter its terminal box only near the edge endpoint (the
 * native view's port overlap); other edge-through-box hits still fail.
 */
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, join, normalize, resolve, sep } from 'node:path'
import { existsSync } from 'node:fs'
import { build } from 'vite'

const outDir = resolve('.tmp/layout-check-dist')
const root = resolve('test/layout-app')
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
}
if (!process.env.PLAYWRIGHT_BROWSERS_PATH && existsSync(resolve('.tmp/playwright-browsers'))) {
  process.env.PLAYWRIGHT_BROWSERS_PATH = resolve('.tmp/playwright-browsers')
}
const { chromium } = await import('playwright')

const cases = [
  ...['trafficLight', 'entryExit', 'delayCancel', 'faultCond', 'actionDemo', 'extreme', 'parallelHistory'].map((name) => ({ name, direction: 'right' })),
  ...['faultCond', 'extreme', 'parallelHistory'].map((name) => ({ name, direction: 'down' })),
]
// Baseline measured from scxmljs 0.6.0 in docs/internal/work-items/0.18-scxmljs-0.6.0.md.
const thresholds = {
  'trafficLight-right': { crossings: 0, collinear: 0 },
  'entryExit-right': { crossings: 0, collinear: 0 },
  'delayCancel-right': { crossings: 0, collinear: 0 },
  'faultCond-right': { crossings: 0, collinear: 0 },
  'actionDemo-right': { crossings: 0, collinear: 1 },
  'extreme-right': { crossings: 1, collinear: 1 },
  'parallelHistory-right': { crossings: 0, collinear: 0 },
  'faultCond-down': { crossings: 0, collinear: 1 },
  'extreme-down': { crossings: 1, collinear: 0 },
  'parallelHistory-down': { crossings: 0, collinear: 0 },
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

async function serve(dir) {
  const server = createServer(async (req, res) => {
    const pathname = new URL(req.url || '/', 'http://x').pathname
    const rel = normalize(pathname === '/' ? '/index.html' : pathname).replace(/^([/\\])+/, '')
    const file = join(dir, rel)
    if (!file.startsWith(`${dir}${sep}`) && file !== dir) {
      res.writeHead(404).end('not found')
      return
    }
    try {
      const body = await readFile(file)
      res.writeHead(200, { 'Content-Type': mime[extname(file)] || 'application/octet-stream' }).end(body)
    } catch {
      res.writeHead(404).end('not found')
    }
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return { server, url: `http://127.0.0.1:${server.address().port}/` }
}

await build({
  configFile: resolve(root, 'vite.config.ts'),
  root,
  logLevel: 'warn',
  build: { outDir, emptyOutDir: true },
})

const { server, url } = await serve(outDir)
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } })
  for (const c of cases) {
    await page.goto(`${url}?name=${c.name}&direction=${c.direction}`, { waitUntil: 'load' })
    await page.waitForFunction(() => (document.getElementById('report')?.textContent || '').startsWith('{'), null, { timeout: 15000 })
    await page.waitForTimeout(250)
    const data = await page.evaluate(() => {
      const view = document.getElementById('view')
      const root = view.shadowRoot
      const diagram = root.querySelector('.diagram')
      const d = diagram.getBoundingClientRect()
      const z = Number(view.zoom) || 1
      const rel = (r) => ({ x: (r.x - d.x) / z, y: (r.y - d.y) / z, w: r.width / z, h: r.height / z })
      const boxes = [...root.querySelectorAll('.box')].map((el) => {
        const r = rel(el.getBoundingClientRect())
        const h = el.querySelector(':scope > .head')
        return { id: el.dataset.state, cls: el.className, ...r, header: h ? rel(h.getBoundingClientRect()) : null }
      })
      const labels = [...root.querySelectorAll('[part~="edge-label"]')]
        .filter((el) => el.classList.contains('label') && el.parentElement === diagram)
        .map((el) => ({ text: el.textContent, ...rel(el.getBoundingClientRect()) }))
      const parse = (path) => {
        const pts = [...path.matchAll(/[ML](-?[\d.]+),(-?[\d.]+)/g)].map((m) => ({ x: +m[1], y: +m[2] }))
        const segs = []
        for (let i = 0; i + 1 < pts.length; i++) segs.push([pts[i], pts[i + 1]])
        return segs
      }
      const edges = [...root.querySelectorAll('svg.edges path.edge')].map((el) => parse(el.getAttribute('d')))
      const area = (a, b) => {
        const x = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x))
        const y = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))
        return x > 1 && y > 1 ? x * y : 0
      }
      const labelLabel = []
      for (let i = 0; i < labels.length; i++) for (let j = i + 1; j < labels.length; j++) {
        if (area(labels[i], labels[j])) labelLabel.push([labels[i].text, labels[j].text])
      }
      const leafs = boxes.filter((b) => !/container/.test(b.cls))
      const headers = boxes.filter((b) => b.header).map((b) => ({ ...b.header, id: b.id }))
      const labelLeaf = []
      for (const l of labels) for (const b of leafs) if (area(l, b)) labelLeaf.push([l.text, b.id])
      const labelHeader = []
      for (const l of labels) for (const b of headers) if (area(l, b)) labelHeader.push([l.text, b.id])
      const leafOverlap = []
      for (let i = 0; i < leafs.length; i++) for (let j = i + 1; j < leafs.length; j++) {
        if (area(leafs[i], leafs[j])) leafOverlap.push([leafs[i].id, leafs[j].id])
      }
      const edgeLeaf = []
      const edgeHeader = []
      for (let ei = 0; ei < edges.length; ei++) {
        const end = edges[ei].at(-1)?.[1] ?? edges[ei][0]?.[1]
        for (const [a, b] of edges[ei]) {
          const len = Math.hypot(b.x - a.x, b.y - a.y)
          const n = Math.max(2, Math.ceil(len / 4))
          for (let k = 1; k < n; k++) {
            const x = a.x + (b.x - a.x) * k / n
            const y = a.y + (b.y - a.y) * k / n
            let hit = false
            for (const bx of leafs) {
              if (!(x > bx.x + 2 && x < bx.x + bx.w - 2 && y > bx.y + 2 && y < bx.y + bx.h - 2)) continue
              const terminal = bx.cls.split(/\s+/).some((c) => c === 'final' || c === 'history')
              const nearEndpoint = terminal && end && Math.hypot(x - end.x, y - end.y) <= 12
              if (nearEndpoint) continue
              edgeLeaf.push([ei, bx.id])
              hit = true
              break
            }
            if (hit) continue
            for (const hx of headers) if (x > hx.x + 2 && x < hx.x + hx.w - 2 && y > hx.y + 2 && y < hx.y + hx.h - 2) {
              edgeHeader.push([ei, hx.id])
              break
            }
          }
        }
      }
      let collinear = 0
      let crossings = 0
      for (let i = 0; i < edges.length; i++) for (let j = i + 1; j < edges.length; j++) {
        for (const [a, b] of edges[i]) for (const [c, dd] of edges[j]) {
          const ah = Math.abs(a.y - b.y) < 0.6
          const av = Math.abs(a.x - b.x) < 0.6
          const ch = Math.abs(c.y - dd.y) < 0.6
          const cv = Math.abs(c.x - dd.x) < 0.6
          if (ah && ch && Math.abs(a.y - c.y) < 1.5) {
            const lo = Math.max(Math.min(a.x, b.x), Math.min(c.x, dd.x))
            const hi = Math.min(Math.max(a.x, b.x), Math.max(c.x, dd.x))
            if (hi - lo > 4) collinear++
          }
          if (av && cv && Math.abs(a.x - c.x) < 1.5) {
            const lo = Math.max(Math.min(a.y, b.y), Math.min(c.y, dd.y))
            const hi = Math.min(Math.max(a.y, b.y), Math.max(c.y, dd.y))
            if (hi - lo > 4) collinear++
          }
          if (ah && cv) {
            const x = c.x
            const y = a.y
            if (x > Math.min(a.x, b.x) + 2 && x < Math.max(a.x, b.x) - 2 && y > Math.min(c.y, dd.y) + 2 && y < Math.max(c.y, dd.y) - 2) crossings++
          }
          if (av && ch) {
            const x = a.x
            const y = c.y
            if (x > Math.min(c.x, dd.x) + 2 && x < Math.max(c.x, dd.x) - 2 && y > Math.min(a.y, b.y) + 2 && y < Math.max(a.y, b.y) - 2) crossings++
          }
        }
      }
      return {
        boxes: boxes.length,
        labels: labels.length,
        labelLabel,
        labelLeaf,
        labelHeader,
        leafOverlap,
        edgeLeaf,
        edgeHeader,
        collinear,
        crossings,
      }
    })
    const key = `${c.name}-${c.direction}`
    const t = thresholds[key]
    assert(data.labelLabel.length === 0, `${key}: 标签-标签重叠为 0`)
    assert(data.labelLeaf.length === 0, `${key}: 标签-叶子状态框重叠为 0`)
    assert(data.labelHeader.length === 0, `${key}: 标签-容器 header 重叠为 0`)
    assert(data.leafOverlap.length === 0, `${key}: 叶子状态框互不重叠`)
    assert(data.crossings <= t.crossings, `${key}: crossings ${data.crossings} <= ${t.crossings}`)
    assert(data.collinear <= t.collinear, `${key}: collinear ${data.collinear} <= ${t.collinear}`)
    assert(data.edgeLeaf.length === 0, `${key}: edgeLeaf 0`)
    assert(data.edgeHeader.length === 0, `${key}: edgeHeader 0`)
  }
  console.log(`\ncheck:layout ${pass} 通过 / ${fail} 失败`)
  if (fail) process.exitCode = 1
} catch (err) {
  console.error('check:layout crashed:', err)
  process.exitCode = 1
} finally {
  await browser.close()
  server.close()
}
