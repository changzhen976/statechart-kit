import '@tinyactors/scxmljs/view'
import {
  trafficLightDoc, entryExitDoc, delayCancelDoc, faultCondDoc,
  actionDemoDoc, extremeDemoDoc, parallelHistoryDoc,
} from '../../src/core/examples'
import { serializeToScxml } from '../../src/core/serializer'

const docs = {
  trafficLight: trafficLightDoc,
  entryExit: entryExitDoc,
  delayCancel: delayCancelDoc,
  faultCond: faultCondDoc,
  actionDemo: actionDemoDoc,
  extreme: extremeDemoDoc,
  parallelHistory: parallelHistoryDoc,
} as const

const params = new URLSearchParams(location.search)
const name = (params.get('name') || 'faultCond') as keyof typeof docs
const direction = params.get('direction') === 'down' ? 'down' : 'right'
const view = document.getElementById('view') as any
view.direction = direction
view.trusted = true
const loaded = new Promise<void>((resolve) => view.addEventListener('scxml-load', () => resolve(), { once: true }))
view.source = serializeToScxml(docs[name]())
await loaded
await document.fonts.ready
await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
await new Promise((r) => setTimeout(r, 250))

const root = view.shadowRoot
const diagram = root.querySelector('.diagram') as HTMLElement
const canvas = root.querySelector('.canvas') as HTMLElement
const boxes = root.querySelectorAll('.box').length
const labels = root.querySelectorAll('[part~="edge-label"]').length
const report = document.getElementById('report')!
report.textContent = JSON.stringify({
  name,
  direction,
  zoom: view.zoom,
  diagram: { w: diagram.offsetWidth, h: diagram.offsetHeight },
  canvas: { w: canvas.clientWidth, h: canvas.clientHeight },
  boxes,
  labels,
})
document.title = `layout ${name} ${direction}`
