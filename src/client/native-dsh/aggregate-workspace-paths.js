import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { isAbsoluteWorkspacePath } from '@deepseek-ai/dsh-util-workspace-path'

const pathAliasesKey = 'dsh.aggregate.workspace-paths'
const absolute = path => typeof path === 'string' && isAbsoluteWorkspacePath(path)

function storedAliases() {
  try {
    const raw = JSON.parse(window.localStorage.getItem(pathAliasesKey)) ?? {}
    return Object.fromEntries(Object.entries(raw).filter(([path, alias]) => absolute(path) && absolute(alias) && path !== alias))
  } catch {
    return {}
  }
}

function applyAliases(previous, confirmed) {
  let next = previous
  for (const [path, canonical] of confirmed) {
    const alias = canonical === path ? undefined : canonical
    if (previous[path] === alias) continue
    if (next === previous) next = { ...previous }
    if (alias === undefined) delete next[path]
    else next[path] = alias
  }
  return next
}

/** 目录列表应来自当前 Host。仅保留该来源已核对的真实目录别名，供页面重开恢复。 */
export function createAggregateWorkspacePaths(signal, workspaceStores) {
  const aliases = createSnapshotStore(storedAliases())
  if (signal.aborted) return aliases
  let requested
  let pending

  async function resolve(paths, active) {
    try {
      const url = new URL('api/aggregate/workspace-paths', document.baseURI)
      const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ paths }), cache: 'no-store', signal: active })
      if (!response.ok) throw new Error('无法核对工作目录。')
      const { paths: identities } = await response.json()
      if (!identities || typeof identities !== 'object') throw new Error('工作目录身份响应无效。')
      if (active.aborted) return

      const confirmed = paths.filter(path => absolute(identities[path])).map(path => [path, identities[path]])
      if (confirmed.length === 0) return
      try {
        // 只写本次核对的目录，避免覆盖其他标签已经保存的别名。
        const stored = storedAliases()
        const next = applyAliases(stored, confirmed)
        if (next !== stored) window.localStorage.setItem(pathAliasesKey, JSON.stringify(next))
      } catch {}
      const previous = aliases.getSnapshot()
      const next = applyAliases(previous, confirmed)
      if (next !== previous) aliases.set(next)
    } catch {
      // 网络失败允许目录下次发布时重试，取消的请求不能改变当前请求或别名。
      if (!active.aborted) requested = undefined
    }
  }

  function refresh() {
    const paths = [...new Set(workspaceStores.flatMap(store => store.getSnapshot().items.map(row => row.path)).filter(absolute))].sort()
    if (requested?.length === paths.length && paths.every((path, index) => path === requested[index])) return
    requested = paths
    pending?.abort()
    if (paths.length) {
      pending = new AbortController()
      void resolve(paths, pending.signal)
    }
  }

  const stops = workspaceStores.map(store => store.subscribe(refresh))
  signal.addEventListener('abort', () => {
    pending?.abort()
    for (const stop of stops) stop()
  }, { once: true })
  refresh()
  return aliases
}
