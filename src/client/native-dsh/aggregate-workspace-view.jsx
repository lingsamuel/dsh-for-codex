import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { useCallback, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { preserveAbsentSessionOrder } from './aggregate-workspace-groups.js'

/** 工作区拖动仅保存本浏览器的聚合顺序。 */
export function createAggregateWorkspaceOrder() {
  return createSnapshotStore([], { persist: { name: 'dsh.aggregate.workspace-order.v1' } })
}

/** 将已有的原生或临时目录组偏好续接到稳定组。缺席来源的偏好留待其重新出现。 */
export function withAggregateWorkspaceView(Native, combined) {
  const { sessions, workspaces, workspaceAliases, manageWorkspace } = combined
  return function AggregateWorkspaceBrowser(props) {
    const { actions, useStore } = props
    const snapshot = useSyncExternalStore(workspaces.list.subscribe, workspaces.list.getSnapshot)
    const view = useStore(state => state)
    const priorView = useRef(view)
    const targets = useRef(new WeakMap())
    const useWorkspaceActionRequest = useCallback(select => props.useWorkspaceActionRequest(request => {
      if (request === null) return select(null)
      if (!targets.current.has(request)) {
        // 原生对话框打开后用这份固定的登记 ID 确认，组内其他来源的变化不会改写目标。
        const owner = manageWorkspace(request.workspaceId)
        targets.current.set(request, owner ? { ...request, workspaceId: owner.displayId } : null)
      }
      return select(targets.current.get(request))
    }), [props.useWorkspaceActionRequest, manageWorkspace])
    const aggregateActions = useMemo(() => ({
      ...actions,
      retainAccountKeys() {},
    }), [actions])

    useLayoutEffect(() => {
      const expansion = { ...view.groupExpansion }
      const order = { ...view.sessionOrderByAccount }
      const migratedOrders = {}
      const prior = priorView.current
      priorView.current = view
      if (view.orderBy === 'manual' && prior.orderBy === 'manual' && prior !== view) {
        const listed = new Set(sessions.list.getSnapshot().ids)
        for (const [key, previous] of Object.entries(prior.sessionOrderByAccount)) {
          const current = order[key] ?? []
          const merged = preserveAbsentSessionOrder(previous, current, listed)
          if (merged.length > current.length) migratedOrders[key] = order[key] = merged
        }
      }
      for (const [previousId, { group }] of workspaceAliases()) {
        const { workspaceId } = group.row
        if (previousId === workspaceId) continue
        if (expansion[workspaceId] === undefined && expansion[previousId] !== undefined) {
          expansion[workspaceId] = expansion[previousId]
          actions.setGroupExpanded(workspaceId, expansion[workspaceId])
        }
        const previousOrder = view.sessionOrderByAccount[previousId]
        if (!previousOrder || view.orderBy !== 'manual') continue
        const current = order[workspaceId] ?? []
        const merged = [...new Set([...current, ...previousOrder])]
        if (merged.length > current.length) migratedOrders[workspaceId] = order[workspaceId] = merged
      }
      if (Object.keys(migratedOrders).length) actions.syncSessionOrders(migratedOrders)
    }, [actions, snapshot, view, workspaceAliases])

    return <Native {...props} actions={aggregateActions} useWorkspaceActionRequest={useWorkspaceActionRequest} />
  }
}
