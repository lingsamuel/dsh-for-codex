import { subscriptionDescriptor, subscriptionNamespace, subscriptionPaths } from '../shared/web-subscriptions.js'

const chunkSize = 64 * 1024

/** 把已有订阅数据源接到 DSH Gateway。每次上行取数请求只允许发出一个有界块。 */
export async function installHostSubscriptions(ctx, routes) {
  const { TypertRemoteService, RemoteError } = await ctx.loader.import('@deepseek-ai/dsh-typert-protocol')
  class WebSubscriptions extends TypertRemoteService {
    constructor() { super(ctx, subscriptionNamespace) }

    async *open(kind, query, signal) {
      const invocation = this.ctx.invocation
      if (invocation.peer.principal.kind !== 'owner') {
        throw new RemoteError('remote-access/denied', '只有 Host 所有者可以订阅实时更新。', {
          action: `${subscriptionNamespace}/open`, reason: 'owner-required',
        })
      }
      const url = new URL(subscriptionPaths[kind], 'http://localhost')
      url.search = query
      const fetch = routes.get(url.pathname)
      const credits = invocation.uplink()[Symbol.asyncIterator]()
      const response = await fetch?.(new Request(url, { signal }))
      if (!response?.ok || !response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
        await response?.body?.cancel()
        throw new RemoteError('gateway/internal', '无法打开实时订阅。', {})
      }
      const reader = response.body.getReader()
      try {
        // 数据源就绪后确认打开，首块内容仍等客户端拉取。
        yield ''
        if ((await credits.next()).done) return
        let chunk
        let offset = 0
        while (!signal.aborted) {
          if (!chunk) {
            const next = await reader.read()
            if (next.done) return
            chunk = next.value
            offset = 0
            if (!chunk.length) { chunk = undefined; continue }
          }
          const end = Math.min(offset + chunkSize, chunk.length)
          const encoded = Buffer.from(chunk.subarray(offset, end)).toString('base64')
          offset = end
          if (offset === chunk.length) chunk = undefined
          yield encoded
          if ((await credits.next()).done) return
        }
      } finally {
        await reader.cancel().catch(() => {})
        reader.releaseLock()
      }
    }
  }
  new WebSubscriptions()
  ctx.typert.register({
    package: 'dsh-for-codex-web-subscriptions',
    face: 'host',
    schemas: [],
    invocations: [subscriptionDescriptor],
    model: { services: [], events: [], objects: [] },
  })
}
