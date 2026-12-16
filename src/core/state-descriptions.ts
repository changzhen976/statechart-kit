import type { ProjectDoc } from './model'

/**
 * 把项目文档中的状态描述映射成官方 `<scxml-view>` 的 `descriptions` 形状：
 * `{ [state.id]: description }`；只保留非空描述，全部为空时返回 undefined。
 */
export function stateDescriptions(doc: ProjectDoc): Record<string, string> | undefined {
  const out: Record<string, string> = {}
  for (const s of doc.states) {
    if (s.description?.trim()) out[s.id] = s.description
  }
  return Object.keys(out).length ? out : undefined
}
