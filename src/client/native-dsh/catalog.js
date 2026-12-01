import { groupThreads, threadTitle } from '../workspaces.js'
import { pinnedSectionId } from '../../shared/thread-sections.js'
import { subagentAddress, subagentPath } from './subagents.js'
import { readPage } from '../api.js'

const noRetention = {}
const mainRetention = { mainView: 1 }

export function remoteFailure(message) {
  return { code: 'codex/history', message }
}

/** 从原生只读接口补齐单个会话，保留目录加载和会话绑定各自的生命周期。 */
export async function loadCodexThread(catalog, threadId, signal) {
  const { threads, childThreads } = catalog.store.getSnapshot()
  if (!childThreads[threadId] && !threads.some(thread => thread.id === threadId)) {
    const { thread } = await readPage('thread-summary', { threadId }, signal)
    if (!thread) throw new Error('原生会话已不可用。')
    catalog.acceptThread(thread)
  }
  signal?.throwIfAborted()
}

/** 先把原生线程补入同一个目录，再交给 DSH 打开。 */
export async function openCodexThread(catalog, navigation, threadId, signal, displaySessionId = id => id) {
  await loadCodexThread(catalog, threadId, signal)
  navigation?.openSession(displaySessionId(threadId))
}

/** 聚合草稿为原生导航提供规范目录，执行仍使用来源实际的工作目录。 */
export function nativeSessionCwd(summary) {
  return summary?.nativeCwd ?? summary?.cwd
}

/** 网页草稿编辑器按当前工作目录查询，原生会话仍由 Host 解析线程 ID。 */
export function sessionReadScope(sessions, id, selected, threadId = id) {
  const state = sessions?.binding(id)?.session.getSnapshot?.()
  if (state?.localDraft !== true && selected?.localDraft !== true) return { threadId }
  const cwd = nativeSessionCwd(sessions?.list?.getSnapshot().byId[id]) || selected?.cwd
  return cwd ? { cwd } : undefined
}

/** 设置面板只用已加载的原生线程读取连接和授权状态。网页占位的 idle 只表示输入栏可编辑。 */
export function selectedLoadedThreadId({ selected }) {
  if (!selected || selected.localDraft || selected.archived || selected.status?.type === 'notLoaded') return undefined
  return selected.id
}

function unixMillis(seconds) {
  return Number.isFinite(seconds) ? seconds * 1000 : 0
}

/** DSH 的最近更新以目录确认的活动为准，保留原生摘要里的时间供其他功能读取。 */
export function threadActivityTime(thread, activityByThread) {
  return activityByThread?.[thread.id] ?? unixMillis(thread.updatedAt)
}

function workspaceTimes(group, isProject, byId) {
  let createdAt = Infinity
  let updatedAt = 0
  for (const thread of group.threads) {
    const created = unixMillis(thread.createdAt || thread.updatedAt)
    if (created) createdAt = Math.min(createdAt, created)
    // Codex 读取未保存的草稿时会返回当前时间，不能把它当成对话活动。
    if (isProject || (!thread.archived && !thread.blank)) {
      updatedAt = Math.max(updatedAt, byId[thread.id].updatedAt)
    }
  }
  return {
    createdAt: new Date(unixMillis(group.createdAt) || (Number.isFinite(createdAt) ? createdAt : 0)).toISOString(),
    updatedAt: new Date(unixMillis(group.updatedAt) || updatedAt).toISOString(),
  }
}

function compareWorkspaces(a, b) {
  const aIsProject = a.workspaceId.startsWith('project:')
  const bIsProject = b.workspaceId.startsWith('project:')
  // 稳定排序保留 Codex 项目顺序，目录 ID 让同一时间的目录排序独立于会话清单。
  if (aIsProject !== bIsProject) return aIsProject ? -1 : 1
  if (aIsProject) return 0
  const recency = Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
  if (recency) return recency
  if (a.workspaceId === b.workspaceId) return 0
  return a.workspaceId < b.workspaceId ? -1 : 1
}

/** 把 Codex 目录和会话投影成 DSH 客户端列表的内存快照。 */
export function projectCatalog({ projects, threads, selected, workspacePaths, busy, error, activityByThread, childThreads = {}, childCatalogs = {} }) {
  const phase = busy || error ? 'pending' : 'ready'
  const ids = threads.map(thread => thread.id)
  const byId = Object.fromEntries([...threads, ...Object.values(childThreads)].map(thread => {
    // DSH 面包屑沿摘要中的直接父级逐级向上查找。
    const address = subagentAddress(thread)
    const title = (address && subagentPath(thread)) || threadTitle(thread)
    const workspacePath = workspacePaths?.[thread.cwd]
    return [thread.id, {
      id: thread.id,
      title,
      displayTitle: title,
      ...(address && { origin: 'subagent', parentId: address.parentSessionId }),
      cwd: thread.cwd || undefined,
      ...(thread.blank && workspacePath && workspacePath !== thread.cwd && { workspacePath }),
      running: thread.status?.type === 'active',
      retainedBy: selected?.id === thread.id ? mainRetention : noRetention,
      blank: Boolean(thread.blank) && thread.status?.type === 'idle',
      updatedAt: threadActivityTime(thread, activityByThread),
    }]
  }))
  const projectionsBySession = Object.fromEntries(Object.entries(childCatalogs).map(([id, value]) => {
    const subagentCatalog = value.ids.map(childId => {
      const thread = childThreads[childId]
      const label = subagentPath(thread) || thread.agentNickname || thread.agentRole || thread.name
      return { id: childId, label, createdAt: unixMillis(thread.createdAt), mode: subagentAddress(thread)?.mode ?? 'unknown' }
    })
    return [id, { state: value.state, error: value.error, values: { subagentCatalog } }]
  }))
  const items = groupThreads(threads, projects, workspacePaths).flatMap(([key, group]) => {
    const path = group.roots[0]
    if (!path) return []
    return [{
      workspaceId: key,
      path,
      ...(group.roots.length > 1 && { roots: group.roots }),
      title: group.name,
      sessionIds: group.threads.map(thread => thread.id),
      ...workspaceTimes(group, key.startsWith('project:'), byId),
    }]
  }).sort(compareWorkspaces)
  return {
    sessions: { ids, byId, phase, projectionsBySession },
    workspaces: {
      items,
      archivedSessionIds: threads.filter(thread => thread.archived).map(thread => thread.id),
      pinnedSessionIds: threads.filter(thread => thread.section?.id === pinnedSectionId).map(thread => thread.id),
      phase,
      state: error ? 'error' : busy ? 'loading' : 'idle',
      error: error ? remoteFailure(error) : null,
    },
  }
}

/** 给 DSH 各层返回稳定的 snapshot 引用，以便 React 订阅使用。 */
export function observe(source, project) {
  let previous
  let value
  return {
    subscribe: source.subscribe,
    getSnapshot() {
      const next = source.getSnapshot()
      if (next !== previous) {
        previous = next
        value = project(next)
      }
      return value
    },
  }
}
