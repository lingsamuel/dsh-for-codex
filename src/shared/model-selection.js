/** 将 Codex 的当前线程设置映射为 DSH 的模型选择，不回填历史请求。 */
export function modelSelectionOf({ modelProvider, model, reasoningEffort }) {
  if (!modelProvider || !model) return null
  return { provider: modelProvider, model, ...(reasoningEffort != null && { reasoningEffort }) }
}

/** 切换 Codex 模型时，按目标模型的目录保留当前档位或采用目标默认档位。 */
export function reasoningEffortForModelSwitch(reasoning, currentEffort) {
  return reasoning?.efforts.some(level => level.id === currentEffort) ? currentEffort : reasoning?.defaultEffort
}

/** Profile 设置按 Codex 的默认提供商 ID 限定模型目录。 */
export function configuredModelGroup(catalog) {
  return catalog?.groups.find(group => group.id === catalog.default?.provider)
}
