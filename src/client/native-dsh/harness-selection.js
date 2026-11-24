const sessionSelectionKey = 'dsh.sessions.current'

/** 读取当前入口的选择。聚合页已在启动图中隔离了该原生存储键。 */
export function readAggregateSelection(storage) {
  try {
    return JSON.parse((storage ?? window.localStorage).getItem(sessionSelectionKey))
  } catch {
    return undefined
  }
}

/** 原生导航会优先使用子地址。失效时释放这一地址，让同一恢复流程检查工作区。 */
export function clearUnavailableChildSelection(storage, selection, saved) {
  const current = selection?.getSnapshot() ?? readAggregateSelection(storage)
  if (current?.sessionId !== saved.sessionId
    || current?.subagentAddress?.childSessionId !== saved.subagentAddress?.childSessionId) return
  const { subagentAddress, ...fallback } = current
  if (selection) selection.set(fallback)
  else try { (storage ?? window.localStorage).setItem(sessionSelectionKey, JSON.stringify(fallback)) } catch {}
}
