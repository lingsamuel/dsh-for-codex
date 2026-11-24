import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { createCodexAdapter } from './codex-adapter.js'
import { installStartupPage, provideSessionSource } from './native-dsh/session-source.jsx'
import { createHarnessControllers } from './native-dsh/harness-controllers.js'
import { withNativeControllers } from './native-dsh/native-controllers.js'
import { installHarnessPicker } from './native-dsh/harness-picker.jsx'
import { clearUnavailableChildSelection, readAggregateSelection } from './native-dsh/harness-selection.js'
import { codexNativeSessionId } from './native-dsh/codex-session-id.js'
import { installWebMode } from './web-mode.jsx'
import { webModePath } from '../shared/web-mode.js'

export const inject = ['slots', 'locale']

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
      await withNativeControllers(ctx, native => {
        if (controller.signal.aborted) return
        const codex = createCodexAdapter(ctx, controller.signal, false, true)
        const selected = readAggregateSelection()
        const displayId = selected?.subagentAddress?.childSessionId ?? selected?.sessionId
        const threadId = codexNativeSessionId(displayId)
        const restore = threadId ? createSnapshotStore(false) : undefined
        const sources = [{ ...native, id: 'dsh', name: 'DSH' }, { ...codex, id: 'codex', name: 'Codex' }]
        const combined = createHarnessControllers(sources, restore)
        codex.start()
        provideSessionSource(ctx, combined)
        if (threadId) {
          // 服务立即注册给启动图，只有导航恢复等待保存的外部会话。超时后可打开原生会话。
          const saved = AbortSignal.any([controller.signal, AbortSignal.timeout(2_000)])
          void codex.loadSession(threadId, saved).catch(() => {}).finally(() => {
            if (selected.subagentAddress && !combined.sessions.list.getSnapshot().byId[displayId]) {
              clearUnavailableChildSelection(undefined, ctx.get('uiWorkspace')?.selection, selected)
            }
            restore.set(true)
          })
        }
        codex.installControls()
        installHarnessPicker(ctx, sources, combined.sessionIdentity)
      })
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
