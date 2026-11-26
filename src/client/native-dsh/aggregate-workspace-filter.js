/** `null` 随聚合来源变化显示全部，空数组保留用户清空选择的结果。 */
export function toggleWorkspaceAgent(selection, availableIds, sourceId) {
  const current = selection ?? availableIds
  return current.includes(sourceId) ? current.filter(id => id !== sourceId) : [...current, sourceId]
}

/** 源筛选仅作用于侧栏，当前正在编辑的空草稿可越过源筛选。 */
export function workspaceSessionFilter(list, matchesSource) {
  const current = Object.entries(list.byId).find(([, row]) => row.retainedBy.mainView > 0)
  const draft = current?.[1].blank ? current[0] : undefined
  return id => id === draft || matchesSource(id)
}

/** 保留已登记项目的原生入口。自动目录要有通过原生归档规则的会话才占一行。 */
export function filterWorkspaceRows(rows, list, includesSession, registered, { archivedSessionIds, archivedFilter }) {
  const archived = new Set(archivedSessionIds)
  const acceptsArchive = id => archivedFilter === 'show' || archived.has(id) === (archivedFilter === 'only')
  return rows.flatMap(row => {
    const sessionIds = row.sessionIds.filter(includesSession)
    if (!registered(row.workspaceId) && !sessionIds.some(id => {
      const summary = list.byId[id]
      return summary && summary.origin !== 'subagent' && (!summary.blank || summary.retainedBy.mainView > 0)
        && acceptsArchive(id)
    })) return []
    return sessionIds.length === row.sessionIds.length ? [row] : [{ ...row, sessionIds }]
  })
}
