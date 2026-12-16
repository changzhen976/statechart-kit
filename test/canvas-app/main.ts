import { emptyDoc, newUid, type ProjectDoc, type StateNode, type TransitionEdge } from '../../src/core/model'
import { mountEditor } from '../../src/vue/index'

function state(uid: string, id: string, kind: StateNode['kind'], parent: string | null, extra: Partial<StateNode> = {}): StateNode {
  return { uid, id, label: id, kind, parent, initial: null, entryActions: [], exitActions: [], ...extra }
}

const sIdle = newUid('s')
const sRun = newUid('s')
const sDone = newUid('s')
const doc: ProjectDoc = emptyDoc('canvas-check')
doc.datamodel = [{ id: 'n', expr: '0' }]
doc.initial = sIdle
doc.states = [
  state(sIdle, 'idle', 'atomic', null, { description: '等待启动的说明' }),
  state(sRun, 'run', 'atomic', null),
  state(sDone, 'done', 'final', null),
]
doc.transitions = [
  { id: 't-start', source: sIdle, target: sRun, event: 'start', cond: 'n >= 0', actions: [] },
  { id: 't-tick', source: sRun, target: sRun, event: 'tick', cond: 'n > 0', actions: [] },
  { id: 't-finish', source: sRun, target: sDone, event: 'finish', cond: '', actions: [] },
] satisfies TransitionEdge[]

const mounted = mountEditor('#app', {
  initialDoc: doc,
  autoLoad: false,
  features: {
    toolbar: false,
    structure: false,
    canvas: true,
    properties: false,
    structuredActions: false,
    variables: false,
    events: false,
    simulation: true,
    simBar: false,
    validation: false,
    explorer: true,
    resizablePanes: false,
    importExport: false,
    examples: false,
    undoRedo: false,
    deploy: false,
    exit: false,
    canvasTransitionTooltip: true,
    nativeStateHelp: new URLSearchParams(location.search).get('nativeHelp') === '1',
    canvasEventForms: new URLSearchParams(location.search).get('eventForms') === '1',
  },
  adapter: {
    load: () => null,
    save: () => {},
    runner: { engine: 'trusted' },
  },
})

;(window as any).__mounted = mounted
