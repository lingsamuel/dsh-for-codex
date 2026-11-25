import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { createCodexAdapter } from './codex-adapter.js'
import { createAcpAdapter } from './native-acp/adapter.js'
import { installAcpControls } from './native-acp/controls.jsx'
import { installStartupPage, provideSessionSource } from './native-dsh/session-source.jsx'
import { createHarnessControllers } from './native-dsh/harness-controllers.js'
import { withNativeControllers } from './native-dsh/native-controllers.js'
import { installHarnessPicker } from './native-dsh/harness-picker.jsx'
import { clearUnavailableChildSelection, readAggregateSelection } from './native-dsh/harness-selection.js'
import { installWebMode } from './web-mode.jsx'
import { webModePath } from '../shared/web-mode.js'

export const inject = ['slots', 'locale']

function installAggregatePage(ctx, signal, mode, native) {
  if (signal.aborted) return
  const codex = createCodexAdapter(ctx, signal, false, true)
  const agents = (mode.acpAgents ?? []).map(agent => createAcpAdapter(ctx, signal, agent, native.workspaces))
  const sources = [{ ...native, id: 'dsh', name: 'DSH' }, { ...codex, id: 'codex', name: 'Codex' }, ...agents]
  const selected = readAggregateSelection()
  const displayId = selected?.subagentAddress?.childSessionId ?? selected?.sessionId
  const restore = displayId ? createSnapshotStore(false) : undefined
  const combined = createHarnessControllers(sources, restore)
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
  codex.installControls()
  if (agents.length) {
    const ids = new Set(agents.map(agent => agent.id))
    installAcpControls(ctx, id => ids.has(combined.sessionIdentity(id).sourceId))
  }
  installHarnessPicker(ctx, sources, combined.sessionIdentity)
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
  if (mode) {
    installWebMode(ctx, mode)
    if (globalThis.__DSH_CODEX_WEB_MODE__?.mode === 'aggregate') {
      await withNativeControllers(ctx, native => installAggregatePage(ctx, controller.signal, mode, native))
      return
    }
    if (globalThis.__DSH_CODEX_WEB_MODE__?.mode !== 'codex') return
  }
  const source = createCodexAdapter(ctx, controller.signal, !mode)
  provideSessionSource(ctx, source)
  source.start()
  installStartupPage(ctx, source.startupReady)
  source.installControls()
}
