export const webModePath = '/api/codex/web-mode'
export const defaultWebPreferences = Object.freeze({ coexist: true, exclusive: false, defaultMode: 'dsh' })

export function acpModeAgentId(mode) {
  return typeof mode === 'string' && /^acp:[a-z0-9_-]+$/i.test(mode) && mode.startsWith('acp:')
    ? mode.slice(4) : undefined
}

/** URL、启动脚本和 Host API 使用同一决策。ACP 模式始终按启用的来源 ID 校验。 */
export function webModeFor({ coexist, exclusive, defaultMode, standalone, acpAgents = [], drainingAcpAgents = [] }, requested) {
  if (exclusive) return 'codex'
  const available = mode => mode === 'codex' || mode === 'aggregate' || mode === 'dsh' && !standalone
    || acpAgents.some(agent => mode === 'acp:' + agent.id)
  if (coexist && available(requested)) return requested
  if (available(defaultMode)) return defaultMode
  if (!standalone) return 'dsh'
  return acpAgents.length || drainingAcpAgents.length ? 'aggregate' : 'codex'
}

export function canKeepWebPage(settings, patch) {
  return settings.coexist && (settings.exclusive ? patch.exclusive === false : patch.defaultMode !== undefined)
}
