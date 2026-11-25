import { EventSourceParserStream } from 'eventsource-parser/stream'

function acpUrl(path, parameters) {
  const url = new URL(`api/acp/${path}`, document.baseURI)
  url.search = new URLSearchParams(parameters)
  return url
}

/** 同一页面的目录、操作和事件流共享 DSH 的认证与文档根路径。 */
export async function acpRequest(path, parameters, signal, action) {
  const response = await fetch(acpUrl(path, parameters), {
    cache: 'no-store', signal,
    ...(action && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(action) }),
  })
  const data = await response.json().catch(() => null)
  if (response.ok && !data && action?.action === 'prompt') throw new TypeError('ACP 提交回执未完整到达。')
  if (!response.ok || !data || data.error) {
    const failure = data?.error
    throw Object.assign(new Error(failure?.message ?? failure ?? `ACP 请求失败（HTTP ${response.status}）。`), {
      code: failure?.code ?? `acp/http-${response.status}`,
    })
  }
  return data
}

/** SSE 可以重新读取权威快照，操作请求由各自的调用方提交一次。 */
export function watchAcpSession(parameters, signal, receive, disconnected) {
  let retry
  async function connect() {
    if (signal.aborted) return
    let reader
    const abort = () => { void reader?.cancel().catch(() => {}) }
    try {
      const response = await fetch(acpUrl('watch', parameters), { signal, cache: 'no-store' })
      if (!response.ok || !response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
        throw new Error('无法读取 ACP 会话更新。')
      }
      signal.throwIfAborted()
      reader = response.body.pipeThrough(new TextDecoderStream()).pipeThrough(new EventSourceParserStream()).getReader()
      signal.addEventListener('abort', abort, { once: true })
      while (!signal.aborted) {
        const frame = await reader.read()
        signal.throwIfAborted()
        if (frame.done) break
        const { event, data } = frame.value
        if (event === undefined || event === 'message' || event === 'snapshot') receive(JSON.parse(data))
      }
      if (!signal.aborted) disconnected(new Error('ACP 会话更新已断开。'))
    } catch (error) {
      if (!signal.aborted) disconnected(error)
    } finally {
      signal.removeEventListener('abort', abort)
      abort()
    }
    if (!signal.aborted) retry = setTimeout(connect, 3_000)
  }
  signal.addEventListener('abort', () => clearTimeout(retry), { once: true })
  void connect()
}
