import { apply, inject } from '../../../forks/dsh-schedule-for-codex/client/index.ts'
import { codexSchedulePath } from '../../shared/schedule-for-codex.js'
import { watchSubscription } from '../web-subscriptions.js'

/** 管理页沿用官方组件，读写和变更通知只使用 Codex 的任务入口。 */
export function installCodexSchedule(ctx, signal, open) {
  const endpoint = new URL(codexSchedulePath.slice(1), document.baseURI)
  ctx.inject(inject, scope => apply(scope, {
    async request(method, params) {
      const response = await fetch(endpoint, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ method, params }), signal,
      })
      return response.json()
    },
    subscribe(listener) {
      const controller = new AbortController()
      watchSubscription(open, 'schedule', '', AbortSignal.any([signal, controller.signal]), listener)
      return () => controller.abort()
    },
  }))
}
