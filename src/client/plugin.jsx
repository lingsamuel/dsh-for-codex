import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { createCodexAdapter } from './codex-adapter.js'
import { createAcpAdapter } from './native-acp/adapter.js'
import { installAcpControls } from './native-acp/controls.jsx'
import { installAcpSettings } from './native-acp/settings.jsx'
import { installStartupPage, provideSessionSource } from './native-dsh/session-source.jsx'
import { createHarnessControllers } from './native-dsh/harness-controllers.js'
import { withNativeControllers } from './native-dsh/native-controllers.js'
import { installHarnessPicker } from './native-dsh/harness-picker.jsx'
import { createAggregateWorkspacePaths } from './native-dsh/aggregate-workspace-paths.js'
import { createAggregateWorkspaceOrder } from './native-dsh/aggregate-workspace-view.jsx'
import { clearUnavailableChildSelection, readAggregateSelection } from './native-dsh/harness-selection.js'
import { installWebMode } from './web-mode.jsx'
import { webModePath } from '../shared/web-mode.js'
import { installClientSubscriptions } from './web-subscriptions.js'

export const inject = ['slots', 'locale', 'remote']

function installAggregatePage(ctx, signal, mode, open, native) {
  if (signal.aborted) return
  const codex = createCodexAdapter(ctx, signal, mode.standalone === true, true, open)
  const base = native?.workspaces ?? codex.workspaces
  const agents = (mode.acpAgents ?? []).map(agent => createAcpAdapter(ctx, signal, agent, base, open))
  // 停用后的来源只保留正在处理的会话，刷新仍能找回待审批或可取消的轮次。
  for (const agent of mode.drainingAcpAgents ?? []) agents.push({ ...createAcpAdapter(ctx, signal, agent, base, open), retiring: true })
  const sources = [{ ...codex, id: 'codex', name: 'Codex' }, ...agents]
  if (native) sources.unshift({ ...native, id: 'dsh', name: 'DSH' })
  const selected = readAggregateSelection()
  const displayId = selected?.subagentAddress?.childSessionId ?? selected?.sessionId
  const restore = displayId ? createSnapshotStore(false) : undefined
  const directories = sources.map(source => source.workspaces.list)
  for (const { id: sourceId, sessions: { list } } of sources) {
    directories.push({
      getSnapshot() {
        const { ids, byId } = list.getSnapshot()
        return { items: ids.flatMap(id => {
          const summary = byId[id]
          return summary?.cwd && (sourceId === 'dsh' || summary.blank) ? [{ path: summary.cwd }] : []
        }) }
      },
      subscribe: listener => list.subscribe(listener),
    })
  }
  const paths = createAggregateWorkspacePaths(signal, directories)
  const workspaceOrder = createAggregateWorkspaceOrder()
  const combined = createHarnessControllers(sources, restore, native ? 'dsh' : 'codex', { paths, workspaceOrder })
  const { sourceId, nativeId } = combined.sessionIdentity(displayId)
  const selectedSource = sources.find(source => source.id === sourceId)
  if (!selectedSource.loadSession) restore?.set(true)
  codex.start()
  provideSessionSource(ctx, combined)
  for (const agent of agents) void agent.start().catch(() => {})
  if (selectedSource.loadSession) {
    // 服务立即注册给启动图，只有导航恢复等待保存的外部会话。超时后可打开原生会话。
    const saved = AbortSignal.any([signal, AbortSignal.timeout(2_000)])
    void selectedSource.loadSession(nativeId, saved).catch(() => {}).finally(() => {
      if (selected.subagentAddress && !combined.sessions.list.getSnapshot().byId[displayId]) {
        clearUnavailableChildSelection(undefined, ctx.get('uiWorkspace')?.selection, selected)
      }
      restore.set(true)
    })
  }
  codex.installControls(combined)
  if (agents.length) {
    const ids = new Set(agents.map(agent => agent.id))
    installAcpControls(ctx, id => ids.has(combined.sessionIdentity(id).sourceId))
  }
  installHarnessPicker(ctx, sources, combined)
}

export async function apply(ctx) {
  const controller = new AbortController()
  ctx.effect(() => () => controller.abort())
  let mode = globalThis.__DSH_CODEX_WEB_MODE__
  if (!mode) {
    // 官方 Web 可在当前页面热装插件。此时仍使用页面已加载的原生会话控制器。
    const response = await fetch(new URL(webModePath.slice(1) + '?mode=dsh', document.baseURI), {
      signal: controller.signal,
    })
    if (response.ok) mode = await response.json()
  }
  if (controller.signal.aborted) return
  const standalone = !mode || mode.standalone === true
  const aggregate = globalThis.__DSH_CODEX_WEB_MODE__?.mode === 'aggregate'
  const refreshesSourceDirectory = aggregate || standalone && new URL(location.href).searchParams.get('mode') !== 'codex'
  installAcpSettings(ctx, controller.signal, refreshesSourceDirectory ? mode?.acpAgents ?? [] : undefined)
  if (mode && !standalone) {
    installWebMode(ctx, mode)
    if (!aggregate && globalThis.__DSH_CODEX_WEB_MODE__?.mode !== 'codex') return
  }
  const open = await installClientSubscriptions(ctx)
  if (controller.signal.aborted) return
  if (aggregate) {
    if (standalone) installAggregatePage(ctx, controller.signal, mode, open)
    else await withNativeControllers(ctx, native => installAggregatePage(ctx, controller.signal, mode, open, native))
    return
  }
  const source = createCodexAdapter(ctx, controller.signal, standalone, false, open)
  provideSessionSource(ctx, source)
  source.start()
  installStartupPage(ctx, source.startupReady)
  source.installControls()
}
