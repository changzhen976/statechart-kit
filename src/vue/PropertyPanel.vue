<script setup lang="ts">
/**
 * 右栏属性：状态 / 转移 / 文档级元数据。
 * 动作先用 textarea（每行一条 DSL）；结构化动作编辑器留给宿主增强（P4）。
 */
import { computed, ref, watch } from 'vue'
import { descendantsOf } from '../core/model'
import type { DoneData, StateKind, StateNode } from '../core/model'
import { isAutoDelayEvent } from '../core/naming'
import { useEditor } from './use-editor'
import ActionListEditor from './ActionListEditor.vue'
import DoneDataEditor from './DoneDataEditor.vue'
import { parseActionLine } from '../core/action-parse'

const editor = useEditor()
const st = computed(() => editor.selectedState)
const tr = computed(() => editor.selectedTransition)

const id = ref('')
const label = ref('')
const description = ref('')
const kind = ref<StateKind>('atomic')
const parent = ref('')
const initial = ref('')
const historyType = ref<'shallow' | 'deep'>('shallow')
const entry = ref('')
const exit = ref('')
const entryArr = ref<string[]>([])
const exitArr = ref<string[]>([])
const idErr = ref('')
const doneErr = ref('')

const event = ref('')
const cond = ref('')
const actions = ref('')
const actionsArr = ref<string[]>([])
const delayOn = ref(false)
const delayMs = ref(5000)
const delayUnit = ref<'s' | 'ms'>('s')
const eventErr = ref('')

/** 目标下拉的哨兵值：表示无 target 的内部转移 */
const INTERNAL_TARGET = '__internal__'
const targetChoice = ref(INTERNAL_TARGET)
const transitionType = ref<'internal' | 'external'>('external')
const targetErr = ref('')

function lines(text: string): string[] {
  return text.split('\n').map((l) => l.trimEnd()).filter((l) => l.length > 0)
}

watch(
  st,
  (s) => {
    idErr.value = ''
    if (!s) return
    id.value = s.id
    label.value = s.label
    description.value = s.description ?? ''
    kind.value = s.kind
    parent.value = s.parent ?? ''
    initial.value = s.initial ?? ''
    historyType.value = s.historyType ?? 'shallow'
    entry.value = s.entryActions.join('\n')
    exit.value = s.exitActions.join('\n')
    entryArr.value = [...s.entryActions]
    exitArr.value = [...s.exitActions]
    doneErr.value = ''
  },
  { immediate: true },
)

watch(
  tr,
  (t) => {
    eventErr.value = ''
    targetErr.value = ''
    if (!t) return
    targetChoice.value = t.target ?? INTERNAL_TARGET
    transitionType.value = t.transitionType ?? 'external'
    event.value = t.event
    cond.value = t.cond
    actions.value = t.actions.join('\n')
    actionsArr.value = [...t.actions]
    delayOn.value = t.delayMs !== undefined
    delayUnit.value = t.delayUnit ?? 's'
    delayMs.value = delayUnit.value === 's' ? (t.delayMs ?? 5000) / 1000 : (t.delayMs ?? 5000)
  },
  { immediate: true },
)

watch(
  () => tr.value?.event,
  (v) => {
    if (v !== undefined && v !== event.value) event.value = v
  },
)

const parentOptions = computed(() => {
  const s = st.value
  if (!s) return []
  const allowed: StateKind[] = s.kind === 'atomic' || s.kind === 'final' ? ['compound'] : ['compound', 'parallel']
  const banned = descendantsOf(editor.doc, s.uid)
  banned.add(s.uid)
  return editor.doc.states.filter((x) => allowed.includes(x.kind) && !banned.has(x.uid))
})
const initialKids = computed(() =>
  st.value ? editor.doc.states.filter((s) => s.parent === st.value!.uid && s.kind !== 'history') : [],
)
const targetlessAllowed = computed(() => {
  const t = tr.value
  if (!t) return false
  return editor.doc.states.find((s) => s.uid === t.source)?.kind !== 'history'
})
const actionEventOptions = computed(() => editor.eventOptions())
const variableOptions = computed(() => editor.doc.datamodel.map((d) => d.id))
const sendIdOptions = computed(() => {
  const ids = new Set<string>()
  const scan = (list: string[]): void => {
    for (const line of list) {
      const a = parseActionLine(line)
      if (a.type === 'send' && a.id) ids.add(a.id)
    }
  }
  for (const s of editor.doc.states) {
    scan(s.entryActions)
    scan(s.exitActions)
  }
  for (const t of editor.doc.transitions) scan(t.actions)
  return [...ids]
})

const eventNames = computed(() =>
  [...new Set(editor.eventOptions().map((e) => e.value))].sort((a, b) => a.localeCompare(b)),
)
const datalistId = 'sce-events-prop'

function commitId(): void {
  if (!st.value) return
  const err = editor.updateState(st.value.uid, { id: id.value })
  idErr.value = err ?? ''
  if (err) id.value = st.value.id
}
function commitLabel(): void {
  if (st.value) editor.updateState(st.value.uid, { label: label.value })
}
function commitDescription(): void {
  if (st.value) editor.updateState(st.value.uid, { description: description.value })
}
function commitKind(): void {
  if (!st.value) return
  const err = editor.updateState(st.value.uid, { kind: kind.value })
  if (err) {
    idErr.value = err
    kind.value = st.value.kind
  }
}
function commitParent(): void {
  if (st.value) editor.setParent(st.value.uid, parent.value || null)
}
function commitInitial(): void {
  if (st.value) editor.updateState(st.value.uid, { initial: initial.value || null })
}
function commitHistoryType(): void {
  if (st.value) editor.updateState(st.value.uid, { historyType: historyType.value })
}
function onDoneDataUpdate(value: DoneData | undefined): void {
  if (!st.value) return
  const err = editor.updateState(st.value.uid, { doneData: value })
  doneErr.value = err ?? ''
}
function commitEntry(): void {
  if (st.value) editor.updateState(st.value.uid, { entryActions: lines(entry.value) })
}
function commitExit(): void {
  if (st.value) editor.updateState(st.value.uid, { exitActions: lines(exit.value) })
}
function onEntryUpdate(v: string[]): void {
  entryArr.value = v
  if (st.value) editor.updateState(st.value.uid, { entryActions: v })
}
function onExitUpdate(v: string[]): void {
  exitArr.value = v
  if (st.value) editor.updateState(st.value.uid, { exitActions: v })
}

function commitEvent(): void {
  if (!tr.value) return
  const name = event.value.trim()
  if (name) {
    const err = editor.validateEventName(name, tr.value.id)
    if (err) {
      eventErr.value = err
      return
    }
  }
  eventErr.value = ''
  editor.updateTransition(tr.value.id, { event: name })
}
function commitTarget(): void {
  if (!tr.value) return
  const target = targetChoice.value === INTERNAL_TARGET ? null : targetChoice.value
  if (target === null && !targetlessAllowed.value) {
    targetErr.value = '历史伪态的默认转移必须有目标状态'
    targetChoice.value = tr.value.target ?? INTERNAL_TARGET
    return
  }
  targetErr.value = ''
  editor.updateTransition(tr.value.id, { target })
}
function commitTransitionType(): void {
  if (tr.value) editor.updateTransition(tr.value.id, { transitionType: transitionType.value })
}
function commitCond(): void {
  if (tr.value) editor.updateTransition(tr.value.id, { cond: cond.value })
}
function commitActions(): void {
  if (tr.value) editor.updateTransition(tr.value.id, { actions: lines(actions.value) })
}
function onActionsUpdate(v: string[]): void {
  actionsArr.value = v
  if (tr.value) editor.updateTransition(tr.value.id, { actions: v })
}
function commitDelayInput(e: Event): void {
  delayMs.value = Number((e.target as HTMLInputElement).value) || 1
  commitDelay()
}
function onDelayUnitChange(e: Event): void {
  const next = (e.target as HTMLSelectElement).value as 's' | 'ms'
  const ms = delayUnit.value === 's' ? delayMs.value * 1000 : delayMs.value
  delayUnit.value = next
  delayMs.value = next === 's' ? ms / 1000 : ms
  commitDelay()
}
function commitDelay(): void {
  if (!tr.value) return
  if (delayOn.value) {
    const raw = Number(delayMs.value) || 1
    editor.updateTransition(tr.value.id, {
      delayMs: Math.max(10, Math.round(delayUnit.value === 's' ? raw * 1000 : raw)),
      delayUnit: delayUnit.value,
    })
  } else {
    editor.updateTransition(tr.value.id, {
      delayMs: undefined,
      delayUnit: undefined,
      ...(isAutoDelayEvent(tr.value.event) ? { event: '' } : {}),
    })
  }
}
function setRootInitial(e: Event): void {
  editor.setDocMeta({ initial: (e.target as HTMLSelectElement).value || null })
}
</script>

<template>
  <div class="sce-panel sce-properties">
    <template v-if="st">
      <div class="sce-panel-head">
        <h3>{{ editor.labels.properties }} · {{ editor.labels.states }}</h3>
        <button class="sce-icon-btn" :disabled="editor.locked" @click="editor.deleteState(st.uid)">×</button>
      </div>

      <div class="sce-field">
        <label>{{ editor.labels.stateId }}</label>
        <input v-model="id" :disabled="editor.locked" @change="commitId" />
        <p v-if="idErr" class="sce-error">{{ idErr }}</p>
      </div>
      <div class="sce-field">
        <label>{{ editor.labels.stateLabel }}</label>
        <input v-model="label" :disabled="editor.locked" @change="commitLabel" />
      </div>
      <div class="sce-field">
        <label>{{ editor.labels.stateDescription }}</label>
        <textarea v-model="description" :disabled="editor.locked" rows="2" @change="commitDescription"></textarea>
      </div>
      <div class="sce-field">
        <label>{{ editor.labels.kind }}</label>
        <select v-model="kind" :disabled="editor.locked" @change="commitKind">
          <option value="atomic">atomic</option>
          <option value="compound">compound</option>
          <option value="parallel">parallel</option>
          <option value="final">final</option>
          <option value="history">history</option>
        </select>
      </div>
      <div class="sce-field">
        <label>{{ editor.labels.parent }}</label>
        <select v-model="parent" :disabled="editor.locked" @change="commitParent">
          <option value="">{{ editor.labels.none }}</option>
          <option v-for="p in parentOptions" :key="p.uid" :value="p.uid">{{ p.label || p.id }}</option>
        </select>
      </div>
      <div v-if="kind === 'compound'" class="sce-field">
        <label>{{ editor.labels.initial }}</label>
        <select v-model="initial" :disabled="editor.locked" @change="commitInitial">
          <option value="">{{ editor.labels.none }}</option>
          <option v-for="k in initialKids" :key="k.uid" :value="k.uid">{{ k.label || k.id }}</option>
        </select>
      </div>
      <div v-if="kind === 'history'" class="sce-field">
        <label>{{ editor.labels.historyType }}</label>
        <select v-model="historyType" :disabled="editor.locked" @change="commitHistoryType">
          <option value="shallow">{{ editor.labels.shallow }}</option>
          <option value="deep">{{ editor.labels.deep }}</option>
        </select>
      </div>
      <div v-if="kind === 'final'" class="sce-field">
        <label>{{ editor.labels.doneData }}</label>
        <DoneDataEditor
          :model-value="st.doneData"
          :disabled="editor.locked"
          @update:model-value="onDoneDataUpdate"
        />
        <p v-if="doneErr" class="sce-error">{{ doneErr }}</p>
      </div>

      <div class="sce-field">
        <label>{{ editor.labels.entryActions }}</label>
        <ActionListEditor
          v-if="editor.features.structuredActions"
          :model-value="entryArr"
          :disabled="editor.locked"
          :variable-options="variableOptions"
          :send-id-options="sendIdOptions"
          :event-options="actionEventOptions"
          :focus-index="editor.focusFor(st.uid, 'entry')"
          @update:model-value="onEntryUpdate"
        />
        <textarea
          v-else
          v-model="entry"
          :disabled="editor.locked"
          :placeholder="editor.labels.actionsHint"
          @change="commitEntry"
        />
      </div>
      <div class="sce-field">
        <label>{{ editor.labels.exitActions }}</label>
        <ActionListEditor
          v-if="editor.features.structuredActions"
          :model-value="exitArr"
          :disabled="editor.locked"
          :variable-options="variableOptions"
          :send-id-options="sendIdOptions"
          :event-options="actionEventOptions"
          :focus-index="editor.focusFor(st.uid, 'exit')"
          @update:model-value="onExitUpdate"
        />
        <textarea
          v-else
          v-model="exit"
          :disabled="editor.locked"
          :placeholder="editor.labels.actionsHint"
          @change="commitExit"
        />
      </div>
    </template>

    <template v-else-if="tr">
      <div class="sce-panel-head">
        <h3>{{ editor.labels.properties }} · {{ editor.labels.transitions }}</h3>
        <button class="sce-icon-btn" :disabled="editor.locked" @click="editor.deleteTransition(tr.id)">×</button>
      </div>
      <p class="sce-meta">
        {{ editor.stateName(tr.source) }} → {{ editor.stateName(tr.target) }}
      </p>
      <p v-if="tr.target === null" class="sce-meta">
        {{ editor.labels.internalTransition }}：只执行动作，不退出/进入状态。
      </p>
      <div class="sce-field">
        <label>{{ editor.labels.target }}</label>
        <select v-model="targetChoice" :disabled="editor.locked" @change="commitTarget">
          <option v-if="targetlessAllowed" :value="INTERNAL_TARGET">{{ editor.labels.internalTransition }}</option>
          <option v-for="s in editor.doc.states" :key="s.uid" :value="s.uid">{{ s.label || s.id }}</option>
        </select>
        <p v-if="targetErr" class="sce-error">{{ targetErr }}</p>
      </div>
      <div v-if="tr.target !== null" class="sce-field">
        <label>{{ editor.labels.transitionType }}</label>
        <select v-model="transitionType" :disabled="editor.locked" @change="commitTransitionType">
          <option value="external">{{ editor.labels.external }}</option>
          <option value="internal">{{ editor.labels.internal }}</option>
        </select>
      </div>
      <div class="sce-field">
        <label>{{ editor.labels.event }}</label>
        <input v-model="event" :list="datalistId" :disabled="editor.locked || tr.delayMs !== undefined" @change="commitEvent" />
        <datalist :id="datalistId">
          <option v-for="name in eventNames" :key="name" :value="name" />
        </datalist>
        <p v-if="eventErr" class="sce-error">{{ eventErr }}</p>
      </div>
      <div class="sce-field">
        <label>{{ editor.labels.cond }}</label>
        <input v-model="cond" :disabled="editor.locked" @change="commitCond" />
      </div>
      <div class="sce-field row">
        <label>
          <input v-model="delayOn" type="checkbox" :disabled="editor.locked" @change="commitDelay" />
          {{ editor.labels.delay }}
        </label>
        <div v-if="delayOn" class="sce-inline row">
          <input v-model.number="delayMs" class="sce-num num" type="number" min="10" step="10" :disabled="editor.locked" @change="commitDelayInput" />
          <select :value="delayUnit" class="unit" :disabled="editor.locked" @change="onDelayUnitChange">
            <option value="s">{{ editor.labels.sequence }}</option>
            <option value="ms">{{ editor.labels.milliseconds }}</option>
          </select>
        </div>
      </div>
      <div class="sce-field">
        <label>{{ editor.labels.entryActions }}</label>
        <ActionListEditor
          v-if="editor.features.structuredActions"
          :model-value="actionsArr"
          :disabled="editor.locked"
          :variable-options="variableOptions"
          :send-id-options="sendIdOptions"
          :event-options="actionEventOptions"
          :focus-index="tr ? editor.focusFor(tr.source, 'transition') : null"
          @update:model-value="onActionsUpdate"
        />
        <textarea
          v-else
          v-model="actions"
          :disabled="editor.locked"
          :placeholder="editor.labels.actionsHint"
          @change="commitActions"
        />
      </div>
    </template>

    <template v-else>
      <div class="sce-panel-head"><h3>{{ editor.labels.properties }}</h3></div>
      <div class="sce-field">
        <label>{{ editor.labels.projectName }}</label>
        <input :value="editor.doc.name" :disabled="editor.readOnly" @change="editor.setDocMeta({ name: ($event.target as HTMLInputElement).value })" />
      </div>
      <div class="sce-field">
        <label>{{ editor.labels.rootInitial }}</label>
        <select :value="editor.doc.initial ?? ''" :disabled="editor.readOnly" @change="setRootInitial">
          <option value="">{{ editor.labels.none }}</option>
          <option v-for="s in editor.topStates" :key="s.uid" :value="s.uid">{{ s.label || s.id }}</option>
        </select>
      </div>
      <p class="sce-meta">选中左侧状态或转移后编辑属性。</p>
    </template>
  </div>
</template>
