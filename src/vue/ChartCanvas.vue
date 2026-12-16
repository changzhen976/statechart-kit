<script setup lang="ts">
/**
 * 主视图宿主：嵌入官方 <scxml-view>，实现"编辑 → 序列化 → 官方重绘"闭环，
 * 并提供点击选中（状态/转移）。缩放/平移完全交给 <scxml-view> 原生实现。
 *
 * 两种模式（互斥）：
 * - 编辑态（默认）：把防抖后的 SCXML 文本写入 `source` 属性 + `autostart="false"`
 *   —— 元素只绘制图表、不启动会话，与 playground 观感完全一致。
 * - 仿真态（editor.sim.running）：把 runner 创建的会话挂到 `session` DOM 属性
 *   —— 元素跟随会话：激活态高亮、转移标签变为可点击发送事件的按钮。
 *   注意：对象属性必须用 DOM property 赋值，不能写 attribute。
 *
 * 导航：0.5.x 的 <scxml-view> 自带 zoom/pan/fit（无限画布、滚轮、pinch、
 * 键盘与底部导航条）。本组件不再维护外层 transform，也不再给元素固定大画布；
 * 只保留点击选中需要的 pointerdown/up 阈值判断。方向切换、仿真开始/结束后
 * 调用元素公开的 `zoom = null` 回到自动 fit。
 *
 * 点击选中（shadow DOM 下 e.target 被 retarget 成宿主，必须用 composedPath 穿透）：
 * - 状态盒子：元素给每个盒子写了 `data-state="<id>"`（含 history 的 H/H*）。
 * - 转移标签（编辑态）：优先用渲染器的 data-transition-id 精确匹配；旧渲染器
 *   回退到"事件 span(精确) + title 目标列表(精确) + cond(截断则前缀)"组合匹配。
 *   仿真态保持官方语义（点击标签=发送事件）。
 *
 * 防抖：属性面板连续输入时避免每次按键都重新编译绘制（250ms）。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import '@tinyactors/scxmljs/view'
import { serializeToDisplayScxml, serializeToScxml } from '../core/serializer'
import { createEngineSession } from '../engine/engine-loader'
import { useEditor } from './use-editor'
import {
  RENDERER_CONTRACT,
  isInteractiveTarget,
  labelFromEvent,
  stateIdFromEvent,
  transitionForFacts,
} from './canvas-contract'
import ScxmlLabelTooltip from './ScxmlLabelTooltip.vue'
import { CANVAS_INITIAL_W } from './canvas-fit'

const editor = useEditor()

const allowEventForms = computed(
  () => editor.features.canvasEventForms === true && editor.sim.running,
)

const selectionText = computed(() => {
  if (editor.selection.kind === 'state' && editor.selectedState) {
    return `状态：${editor.selectedState.label || editor.selectedState.id}（${editor.selectedState.id}）`
  }
  if (editor.selection.kind === 'transition' && editor.selectedTransition) {
    const t = editor.selectedTransition
    return `转移：${editor.stateName(t.source)} → ${editor.stateName(t.target)}`
  }
  return ''
})
const viewEl = ref<any>(null)
const panEl = ref<HTMLElement | null>(null)
const explorerEl = ref<any>(null)
const explorerOn = ref(false)
const explorerStateUid = ref<string | null>(editor.selectedState?.uid ?? null)
let explorerLoad: Promise<unknown> | null = null
let previewSession: { dispose(): void } | null = null
let previewTimer: ReturnType<typeof setTimeout> | null = null
let previewGen = 0

const explorerState = computed(() =>
  explorerStateUid.value === null
    ? null
    : (editor.doc.states.find((s) => s.uid === explorerStateUid.value) ?? null),
)
const explorerTransitions = computed(() =>
  explorerState.value
    ? editor.doc.transitions.filter((t) => t.source === explorerState.value!.uid)
    : [],
)

/** 视口尺寸只用于方向 auto 断点；导航尺寸由 <scxml-view> 自己维护。 */
const viewportW = ref(CANVAS_INITIAL_W)
let ro: ResizeObserver | null = null
let directionFitTimer: ReturnType<typeof setTimeout> | null = null

// ───────────────── 布局方向管理 ─────────────────
// 不用元素的 direction="auto"：其内部只在"宽度大幅变化"时重排，侧栏开合等场景
// 会残留旧布局。改为：宽度滞回（down→right 需 ≥1100；right→down 只需 <900，
// 避免临界抖动）自动判定 + 用户可显式锁定纵向/横向。direction 属性赋值官方
// 语义即"重排"；赋值时机在 DOM 宽度应用之后（flush: 'post'），消除时序错位。

const NARROW_BREAK = 900 // 横向 → 纵向
const WIDE_BREAK = 1100 // 纵向 → 横向
const dirMode = ref<'auto' | 'down' | 'right'>('auto')
const dirName = ref<'down' | 'right'>('right')
let lastDirMode: 'auto' | 'down' | 'right' = 'auto'

function hysteresis(w: number): 'down' | 'right' {
  if (dirName.value === 'down') return w >= WIDE_BREAK ? 'right' : 'down'
  return w < NARROW_BREAK ? 'down' : 'right'
}

watch(
  [dirMode, viewportW] as const,
  async ([m, w]) => {
    const modeChanged = m !== lastDirMode
    lastDirMode = m
    const want = m === 'auto' ? hysteresis(w) : m
    if (want === dirName.value) return
    dirName.value = want
    await nextTick() // 先让画布宽度样式生效，再赋方向重排
    const el = viewEl.value
    if (el) el.direction = want
    // 只有作者显式切换方向才自动 fit；窗口/侧栏 resize 导致的 auto 切换
    // 不重置用户当前缩放（需求 KIT-014 的“侧栏调宽不强制重置视图”）。
    if (!modeChanged) return
    // 官方 view 在 direction 赋值后异步重排；双 rAF + 延迟兜底，避免量到旧布局。
    if (directionFitTimer) clearTimeout(directionFitTimer)
    await nextTick()
    requestAnimationFrame(() => {
      fitView()
      directionFitTimer = setTimeout(() => {
        directionFitTimer = null
        fitView()
      }, 140)
    })
  },
  { flush: 'post' },
)


let timer: ReturnType<typeof setTimeout> | null = null

function stateDescriptions(): Record<string, string> | undefined {
  const out: Record<string, string> = {}
  for (const s of editor.doc.states) {
    if (s.description?.trim()) out[s.id] = s.description
  }
  return Object.keys(out).length ? out : undefined
}

/** 把当前文档序列化后推给官方渲染器（仅编辑态） */
function pushSource(): void {
  const el = viewEl.value
  if (!el || editor.sim.running) return
  el.descriptions = stateDescriptions()
  el.source = serializeToDisplayScxml(editor.doc)
  scheduleContractProbe(1200)
}

let probeTimer: ReturnType<typeof setTimeout> | null = null
let probeTries = 0
/**
 * 官方渲染契约探测：文档含「会渲染标签的转移」（有事件或有 cond）但画布
 * 找不到任何 edge-label → 官方结构变化，画布点击选中已静默失效。
 * 把这类失效从「用户无感知的功能坏死」变成 console 可发现。
 * 0.5.x 的 source 重编译比旧版慢，首轮量不到时再等两轮，避免误报。
 */
function scheduleContractProbe(delay = 600): void {
  if (probeTimer) clearTimeout(probeTimer)
  probeTries = 0
  probeTimer = setTimeout(runContractProbe, delay)
}
function runContractProbe(): void {
  const root = (viewEl.value as unknown as { shadowRoot?: ShadowRoot })?.shadowRoot
  if (!root) return
  const labelWorthy = editor.doc.transitions.some((t) => t.event || t.cond)
  const labels = root.querySelectorAll(`[part~="${RENDERER_CONTRACT.edgeLabelPart}"]`).length
  if (!labelWorthy || labels > 0) return
  if (probeTries++ < 6) {
    probeTimer = setTimeout(runContractProbe, 800)
    return
  }
  console.warn(
    '[ChartViewHost] 官方渲染契约变化：文档含转移但画布无 edge-label，画布点击选中转移已失效——请核对 canvas-contract.ts 的 RENDERER_CONTRACT 并跑 npm run check:vue',
  )
}

let fitTimer: ReturnType<typeof setTimeout> | null = null
/** 等元素完成编译绘制后量取内容尺寸并适应窗口 */
function scheduleFit(): void {
  if (fitTimer) clearTimeout(fitTimer)
  fitTimer = setTimeout(() => fitView(), 400)
}

// 深层编辑（同一 doc 引用）→ 防抖重绘；不自动适应，避免打断用户的缩放/平移
watch(
  () => editor.doc,
  () => {
    if (editor.sim.running) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(pushSource, 250)
  },
  { deep: true },
)

// 整文档替换（打开工程/示例/新建）→ 重绘并自动适应一次
watch(
  () => editor.doc,
  () => {
    if (editor.sim.running) return
    scheduleFit()
  },
)

// 仿真状态翻转：运行时附加会话；停止后回到 source 模式并恢复最新文档。
// 每次开始/结束仿真把视图切回"整图"并复位缩放，Explorer 只在本次运行中按需进入。
watch(
  () => editor.sim.running,
  (running) => {
    fitView()
    const el = viewEl.value
    if (el) {
      if (running) {
        el.session = editor.runner.sessionOrNull ?? undefined
      } else {
        el.session = undefined
        pushSource()
      }
    }
    if (running) {
      if (explorerOn.value) {
        disposePreviewSession()
        detachExplorer()
        void attachLiveExplorer()
      }
      return
    }
    detachExplorer()
    disposePreviewSession()
    if (explorerOn.value && editor.features.explorer) {
      void reloadPreviewExplorer()
    } else {
      explorerOn.value = false
    }
  },
)

// ───────────────── Explorer（官方 <scxml-explorer>） ─────────────────
// 仿真时 attach runner 的活会话；编辑时 attach 一个 **未 start** 的预览会话，
// 只编译模型、不执行 entry/定时器/脚本。按需动态加载 explorer。

async function ensureExplorerLoaded(): Promise<void> {
  if (!explorerLoad) {
    explorerLoad = import('@tinyactors/scxmljs/explorer').catch((err) => {
      explorerLoad = null
      throw err
    })
  }
  await explorerLoad
}

function configureExplorer(el: any): void {
  if (editor.adapter.explorerStrings) el.strings = editor.adapter.explorerStrings
}

function detachExplorer(): void {
  const el = explorerEl.value
  if (!el) return
  try {
    el.detach?.()
  } catch {
    /* 元素已卸载时忽略 */
  }
}

function disposePreviewSession(): void {
  previewGen++
  if (previewTimer) {
    clearTimeout(previewTimer)
    previewTimer = null
  }
  previewSession?.dispose()
  previewSession = null
}

async function attachLiveExplorer(): Promise<void> {
  if (!explorerOn.value || !editor.sim.running) return
  const session = editor.runner.sessionOrNull
  if (!session) {
    explorerOn.value = false
    return
  }
  try {
    await ensureExplorerLoaded()
    await nextTick()
    if (!explorerOn.value || !editor.sim.running) return
    const el = explorerEl.value
    if (!el) return
    disposePreviewSession()
    configureExplorer(el)
    el.attach({ session })
  } catch (err) {
    explorerOn.value = false
    editor.pushLog(
      'system',
      `Explorer 加载失败：${err instanceof Error ? err.message : String(err)}`,
      'error',
    )
  }
}

async function reloadPreviewExplorer(): Promise<void> {
  if (!explorerOn.value || editor.sim.running) return
  const gen = ++previewGen
  const xml = serializeToScxml(editor.doc)
  try {
    // 预览只编译模型，不 start；trusted 避免为了结构视图加载 QuickJS。
    const domParser = editor.adapter.domParser ?? editor.adapter.runner?.domParser
    const session = await createEngineSession(xml, {
      engine: 'trusted',
      ...(domParser ? { domParser } : {}),
    })
    if (gen !== previewGen || !explorerOn.value || editor.sim.running) {
      session.dispose()
      return
    }
    await ensureExplorerLoaded()
    await nextTick()
    if (gen !== previewGen || !explorerOn.value || editor.sim.running) {
      session.dispose()
      return
    }
    const el = explorerEl.value
    if (!el) {
      session.dispose()
      return
    }
    detachExplorer()
    previewSession?.dispose()
    previewSession = session
    configureExplorer(el)
    el.attach({ session })
  } catch (err) {
    if (gen !== previewGen) return
    previewSession?.dispose()
    previewSession = null
    editor.pushLog(
      'system',
      `Explorer 预览失败：${err instanceof Error ? err.message : String(err)}`,
      'error',
    )
  }
}

async function toggleExplorer(): Promise<void> {
  if (!editor.features.explorer) return
  if (explorerOn.value) {
    explorerOn.value = false
    detachExplorer()
    disposePreviewSession()
    return
  }
  explorerOn.value = true
  if (editor.sim.running) await attachLiveExplorer()
  else await reloadPreviewExplorer()
}

function onExplorerSelect(event: Event): void {
  const detail = (event as CustomEvent<{ state?: { id?: string } }>).detail
  const id = detail?.state?.id
  if (!id) return
  const state = editor.doc.states.find((s) => s.id === id)
  if (!state) return
  explorerStateUid.value = state.uid
  editor.select('state', state.uid)
}

function selectExplorerTransition(id: string): void {
  editor.select('transition', id)
}

watch(
  () => editor.state.revision,
  () => {
    if (!explorerOn.value || editor.sim.running) return
    if (previewTimer) clearTimeout(previewTimer)
    previewTimer = setTimeout(() => {
      previewTimer = null
      void reloadPreviewExplorer()
    }, 300)
  },
)

watch(
  () => editor.selection,
  (sel) => {
    if (sel.kind === 'state' && sel.id) explorerStateUid.value = sel.id
  },
  { deep: true },
)

function onViewLoad(): void {
  // 编译完成后再量标签；source 重绘也会触发，避免首轮 DOM 尚未生成时误报。
  scheduleContractProbe(400)
}

onMounted(() => {
  const el = viewEl.value
  if (el) {
    el.fit = true
    el.addEventListener('scxml-load', onViewLoad)
  }
  pushSource()
  scheduleFit()
  // 只记录视口宽度用于方向 auto 断点；zoom/pan/fit 由元素自己处理。
  if (panEl.value) {
    ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect
      if (!r) return
      viewportW.value = Math.max(480, Math.round(r.width))
    })
    ro.observe(panEl.value)
  }
})
onBeforeUnmount(() => {
  viewEl.value?.removeEventListener?.('scxml-load', onViewLoad)
  if (probeTimer) clearTimeout(probeTimer)
  if (timer) clearTimeout(timer)
  if (directionFitTimer) clearTimeout(directionFitTimer)
  ro?.disconnect()
  detachExplorer()
  disposePreviewSession()
})

// ───────────────── 缩放 / 平移层（手势阈值模型） ─────────────────

const CLICK_SLOP = 4 // 与官方 pan 的 4px 阈值对齐；更大的位移不触发选中

/**
 * 回到元素自己的自动适配。
 * 0.5.x 的 `zoom = null` 会清掉显式 pan 并重新按元素宽度适配；pan/滚轮/pinch
 * 由 <scxml-view> 内部处理，宿主不再维护 transform。
 */
function fitView(): void {
  const el = viewEl.value
  if (!el) return
  el.zoom = null
}

interface Press {
  x: number
  y: number
  stateId: string | null
  tid: string | null
  interactive: boolean
}
let press: Press | null = null

function onPointerDown(e: PointerEvent): void {
  if (e.button !== 0) return
  const interactive = isInteractiveTarget(e)
  // 转移标签：编辑态点击=选中（无会话时官方为空操作）；仿真态点击=发送事件（官方）
  // ——两种模式下都同步选中该转移，定位到左栏分组与属性面板。
  // 注意：官方 edge-label 在旧版是 SPAN，0.5.x 可能是 button（part="transition edge-label"）；
  // 不能用 interactive 作匹配前置条件，否则所有转移的画布点击选中全部失效。
  const found = labelFromEvent(e, RENDERER_CONTRACT.eventless)
  const tid = found ? (transitionForFacts(editor.doc, found.facts)?.id ?? null) : null
  press = {
    x: e.clientX,
    y: e.clientY,
    stateId: stateIdFromEvent(e),
    tid,
    interactive,
  }
}

function onPointerCancel(): void {
  press = null
}

function onPointerUp(e: PointerEvent): void {
  if (!press) return
  const { stateId, tid, interactive } = press
  const moved = Math.abs(e.clientX - press.x) + Math.abs(e.clientY - press.y) >= CLICK_SLOP
  press = null
  if (moved) return // 原生 pan：不触发选中
  if (tid) {
    editor.select('transition', tid)
    return
  }
  if (interactive) return // 官方按钮（发送/折叠/help/zoom 等）不参与选中
  if (stateId) {
    const s = editor.doc.states.find((x) => x.id === stateId)
    if (s) {
      editor.select('state', s.uid)
      return
    }
  }
  editor.select(null, null) // 空白点击取消选中
}

// 渲染契约与标签匹配集中在 canvas-contract.ts；这里只做选中与交互。
</script>

<template>
  <div class="chart-host" :class="{ 'help-hidden': editor.features.nativeStateHelp !== true }">
    <div
      ref="panEl"
      class="zoom-pan"
      @pointerdown="onPointerDown"
      @pointerup="onPointerUp"
      @pointercancel="onPointerCancel"
    >
      <scxml-view
        ref="viewEl"
        class="view"
        :direction="dirName"
        :interactive="editor.sim.running"
        autostart="false"
        trusted
        :event-forms="allowEventForms ? 'auto' : 'off'"
      ></scxml-view>
      <div v-if="explorerOn" class="explorer-host">
        <scxml-explorer ref="explorerEl" @scxml-select="onExplorerSelect"></scxml-explorer>
        <div class="explorer-transitions">
          <div class="explorer-transitions-head">
            <span>{{ editor.labels.explorerTransitions }}</span>
            <span class="sce-count">{{ explorerTransitions.length }}</span>
          </div>
          <div v-if="!explorerState" class="explorer-transitions-empty">{{ editor.labels.explorerNoState }}</div>
          <div v-else-if="!explorerTransitions.length" class="explorer-transitions-empty">{{ editor.labels.explorerNoTransitions }}</div>
          <button
            v-for="t in explorerTransitions"
            :key="t.id"
            class="explorer-transition"
            :class="{ on: editor.selection.kind === 'transition' && editor.selection.id === t.id }"
            @click="selectExplorerTransition(t.id)"
          >
            <span class="ev">{{ t.event || 'ε' }}</span>
            <span v-if="t.cond" class="cond">[{{ t.cond }}]</span>
            <span class="to">→ {{ t.target === null ? editor.labels.internalTransition : editor.stateName(t.target) }}</span>
          </button>
        </div>
      </div>
      <div class="top-right">
        <button
          v-if="editor.features.explorer"
          class="explorer-toggle"
          :class="{ on: explorerOn }"
          @click="toggleExplorer"
        >{{ editor.labels.explorer }}</button>
        <div v-if="editor.doc.states.length > 0" class="dir-switch">
          <button :class="{ on: dirMode === 'down' }" title="纵向布局" @click="dirMode = 'down'">纵向</button>
          <button :class="{ on: dirMode === 'right' }" title="横向布局" @click="dirMode = 'right'">横向</button>
          <button :class="{ on: dirMode === 'auto' }" title="随宽度自动切换（滞回断点 900/1100px）" @click="dirMode = 'auto'">自动</button>
        </div>
      </div>

      <div v-if="editor.doc.states.length === 0" class="empty">
        <p>空文档</p>
        <p class="sub">从左侧结构面板添加状态，或用工具栏打开示例</p>
      </div>
      <div class="sel-meta" aria-live="polite">{{ selectionText }}</div>
    </div>
    <ScxmlLabelTooltip
      :view="viewEl"
      :doc="editor.doc"
      :enabled="editor.features.canvasTransitionTooltip === true"
    />
  </div>
</template>

<style scoped>
.chart-host {
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.zoom-pan {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.view {
  width: 100%;
  height: 100%;
  border: 0 !important;
  border-radius: 0 !important;
  background: transparent !important;
  box-shadow: none !important;
}
.explorer-host {
  position: absolute;
  inset: 0;
  z-index: 5;
  background: var(--scxml-surface);
}
.explorer-host scxml-explorer {
  display: block;
  width: 100%;
  height: 100%;
}
.explorer-transitions {
  position: absolute;
  left: 12px;
  bottom: 12px;
  z-index: 6;
  width: 280px;
  max-height: 42%;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 8px;
  border: 1px solid var(--scxml-border-2);
  border-radius: 8px;
  background: color-mix(in srgb, var(--scxml-surface) 94%, transparent);
  box-shadow: var(--scxml-shadow, 0 4px 16px rgba(0, 0, 0, 0.18));
}
.explorer-transitions-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 4px;
  font: 600 11px var(--scxml-font-sans);
  color: var(--scxml-fg-muted);
}
.explorer-transitions-empty {
  padding: 4px 2px;
  font: 11px var(--scxml-font-sans);
  color: var(--scxml-fg-subtle);
}
.explorer-transition {
  display: flex;
  align-items: baseline;
  gap: 6px;
  width: 100%;
  padding: 4px 6px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--scxml-fg);
  text-align: left;
  font: 11px var(--scxml-font-mono);
  cursor: pointer;
}
.explorer-transition:hover {
  background: var(--scxml-surface-2);
}
.explorer-transition.on {
  border-color: var(--scxml-accent);
  background: var(--scxml-accent-subtle);
}
.explorer-transition .cond { color: var(--scxml-fg-muted); }
.explorer-transition .to {
  margin-left: auto;
  color: var(--scxml-fg-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.explorer-toggle {
  font: 11px var(--scxml-font-sans);
  padding: 4px 10px;
  border: 1px solid var(--scxml-border-2);
  border-radius: 6px;
  background: var(--scxml-surface);
  color: var(--scxml-fg-muted);
  cursor: pointer;
}
.explorer-toggle.on {
  background: var(--scxml-accent);
  border-color: var(--scxml-accent);
  color: var(--scxml-on-accent);
}

.top-right {
  position: absolute;
  top: 8px;
  right: 12px;
  display: flex;
  align-items: center;
  gap: 8px;
  z-index: 10;
}
.mode-switch {
  display: flex;
  border: 1px solid var(--scxml-border-2);
  border-radius: 6px;
  overflow: hidden;
  background: var(--scxml-surface);
}
.mode-switch button {
  font: 11px var(--scxml-font-sans);
  padding: 4px 10px;
  border: none;
  background: transparent;
  color: var(--scxml-fg-muted);
  cursor: pointer;
}
.mode-switch button.on {
  background: var(--scxml-accent);
  color: var(--scxml-on-accent);
}
.mode-switch button:hover:not(.on) {
  background: var(--scxml-surface-2);
}
.dir-switch {
  display: flex;
  border: 1px solid var(--scxml-border-2);
  border-radius: 6px;
  overflow: hidden;
  background: var(--scxml-surface);
}
.dir-switch button {
  font: 11px var(--scxml-font-sans);
  padding: 4px 10px;
  border: none;
  background: transparent;
  color: var(--scxml-fg-muted);
  cursor: pointer;
}
.dir-switch button.on {
  background: var(--scxml-accent);
  color: var(--scxml-on-accent);
}
.dir-switch button:hover:not(.on) {
  background: var(--scxml-surface-2);
}

.empty {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  pointer-events: none;
  font: 600 15px var(--scxml-font-sans);
  color: var(--scxml-fg-muted);
}
.empty .sub {
  font: 12px var(--scxml-font-sans);
  font-weight: 400;
  color: var(--scxml-fg-subtle);
}
</style>
