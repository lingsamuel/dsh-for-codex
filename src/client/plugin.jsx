import { createCodexAdapter } from './codex-adapter.js'
import { installStartupPage, provideSessionSource } from './native-dsh/session-source.jsx'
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
    if (globalThis.__DSH_CODEX_WEB_MODE__?.mode !== 'codex') return
  }
  const source = createCodexAdapter(ctx, controller.signal, !mode)
  provideSessionSource(ctx, source)
  source.start()
  installStartupPage(ctx, source.startupReady)
  source.installControls()
}
