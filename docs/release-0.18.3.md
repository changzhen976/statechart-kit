# statechart-kit v0.18.3

> 适用版本：`statechart-kit@0.18.3`，依赖 `@tinyactors/scxmljs@0.6.0`。
> 本说明同时覆盖 0.18.0–0.18.3 的连续改动（上一稳定版本为 0.17.0）。

## 重点

- 升级到 `@tinyactors/scxmljs@0.6.0`，获得新版整图分层布局：标签独立节点、长边直线化、
  并行/历史/错误终态布线优化。
- 适配 0.6.0 会话时序：终态 macrostep 前移，`SessionRunner` 不再重复派发终态
  `active`；新增 `done.disposed` 和 0.6 观察事件透传。
- 编辑器新增状态描述和官方帮助、help/event-forms feature 开关。
- 新增布局几何门禁 `check:layout`，并纳入 `verify:release`、CI 和发布 workflow。
- 抽出 `stateDescriptions(doc)` core helper，供编辑器与宿主共用。

## 变更

### scxmljs 0.6.0 与会话

- `@tinyactors/scxmljs` 从 `0.5.1` 精确升级到 `0.6.0`。
- `SessionRunner` 透传 `enqueue`、`sendscheduled`、`sendcancelled`，以及 `send` 的
  `sendType` / `delay` / `processor` / `triggerId` 字段。
- `RunnerDoneEvent.disposed` 在 `dispose()` 结束时为 true。
- 修复 0.6.0 终态时序导致的重复终态 `active`；保留旧引擎的 done 兜底。

### 编辑器

- `StateNode.description?: string`；属性面板可编辑，保存在 `ProjectDoc` 中。
  `ChartCanvas` 将描述映射到官方 `<scxml-view>.descriptions`。
- `EditorFeatures.nativeStateHelp`（默认 `false`）：显示官方 per-state `?` 帮助。
- `EditorFeatures.canvasEventForms`（默认 `false`）：仿真态允许 `event-forms="auto"`；
  编辑态始终关闭事件表单。
- 状态描述不写入 SCXML 语义，也不会自动变成导出 SCXML 的注释。

### 布局回归

- `check:layout` 覆盖 7 个内置示例及 3 个向下布局方向；检查标签/盒子重叠、边穿框、
  交叉和共线阈值。
- `check:layout` 纳入 history box；终态/历史入边只允许端点 12px 容差；移除
  `trafficLight` / `delayCancel` 的 case 级 `edgeLeaf` 豁免。
- `verify:release` = `verify:all` + `check:canvas` + `check:layout`；CI Node 24 和
  publish workflow 都执行浏览器门禁。

### 其他

- 新增 core 导出 `stateDescriptions(doc)`。
- `SessionRunner` 的 `send` 字段映射与 `sendscheduled` / `sendcancelled` 共用 helper。
- 更新 README、AGENTS、session-events 文档与布局对比图。

## 兼容性

- Node.js：`>=22.3`；ESM only。
- Vue：optional peer `^3.5`。
- `ProjectDoc` 新增可选的 `StateNode.description`；旧文档无需迁移。
- `RunnerEvent` 为新增字段和新增事件类型，属于向后兼容扩展；仍建议宿主使用
  `SessionRunner`，不要直接假设底层 macrostep 与 done 的相对顺序。
- 直接依赖 `@tinyactors/scxmljs` 的宿主（scxml-creator、Node-RED）必须同步升到
  `0.6.0`，否则会出现两套 `<scxml-view>`/布局实现。
- 没有 fork scxmljs；KIT-002 仍作为已知上游限制保留。

## 验证

- `npm run verify:release`：通过
  - typecheck、11 套测试、build、baseline、check:vue、check:pack
  - `check:canvas`：25/25
  - `check:layout`：80/80
- 浏览器门禁在 Node 24 + Playwright Chromium 执行；CI 矩阵包含 Node 22.9/24。
- creator `0.16.9` 已使用本版本并在 HA 测试服务验证（`scxmljs-creator:test-m16`）。

## 已知限制

- **KIT-002**：`<parallel>` 直接挂 `<history>` 且转移指向 history 时，scxmljs 0.6.0
  的布局仍可能抛异常；本版本不 fork、不修复。
- **KIT-005**：个别示例仍有 1 段共线边/交叉基线，布局门禁按已知阈值放行；属于上游
  0.6.0 布局的已知观察项。
- 官方原生 zoom/fit 是 hover 显示、fit 按钮在离开自动 fit 后出现的交互；kit 保持原生，
  不额外覆盖。

## 升级与发布步骤

1. 确认发布 tag 与 `package.json` 版本一致：`v0.18.3`。
2. 在 GitHub Actions 手动运行 `publish` workflow，或推送 `v0.18.3` tag 触发。
3. 发布前 workflow 会执行 `verify:all`、`check:canvas`、`check:layout`，然后执行
   `npm publish --access public --provenance`。
4. 发布后验证：

```bash
npm view statechart-kit@0.18.3 version dist.tarball dist.fileCount
```

5. 宿主升级：将 `@tinyactors/scxmljs` 同步升级到 `0.6.0`，并替换 vendored
   `statechart-kit` tarball；不要只升级一侧。

## 本次不包含

- `KIT-002` 修复。
- npm 发布本身（由 GitHub 手动触发）。
- Node-RED 插件升级；其适配计划见插件仓库
  `docs/kit-0.18.3-adaptation-plan.md`。
