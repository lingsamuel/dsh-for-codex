import { codexFileScopePrefix } from '../../shared/dual-web-entry.js'

/** 从聚合会话身份取得 Codex 原生 ID，其他来源保留各自的路由。 */
export function codexNativeSessionId(displayId) {
  return typeof displayId === 'string' && displayId.startsWith(codexFileScopePrefix)
    ? displayId.slice(codexFileScopePrefix.length) || undefined : undefined
}

/** 为 Codex 原生 ID 加上 Web 聚合路由使用的来源标记。 */
export function codexDisplaySessionId(nativeId) {
  return codexFileScopePrefix + nativeId
}
