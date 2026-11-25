import { EventSourceParserStream } from 'eventsource-parser/stream'

const idleTimeoutMs = 45_000
const retryDelayMs = 3_000

/** 通过 DSH Gateway 打开目录或会话订阅。两种订阅各自保存重连状态。 */
export function openLiveWatch(threadId, { receive, changeMode, queue, questions, backgroundTerminals, accountRateLimits, itemCursor, checkpoint }, signal, open) {
  if (signal.aborted) return
  const params = new URLSearchParams()
  if (threadId) params.set('threadId', threadId)
  else params.set('scope', 'catalog')
  if (threadId && queue) params.set('queue', '1')
  if (threadId && questions) params.set('questions', '1')
  if (threadId && itemCursor) params.set('itemCursor', itemCursor)
  if (!threadId && backgroundTerminals) params.set('backgroundTerminals', '1')
  if (!threadId && accountRateLimits) params.set('accountRateLimits', '1')
  let connection
  let retryTimer

  async function connect() {
    if (signal.aborted) return
    const attempt = new AbortController()
    connection = attempt
    let idleTimer
    let restart = false

    function waitForBytes() {
      clearTimeout(idleTimer)
      idleTimer = setTimeout(() => attempt.abort(), idleTimeoutMs)
    }

    function stopWaiting() {
      clearTimeout(idleTimer)
      idleTimer = undefined
    }

    try {
      waitForBytes()
      const response = await open('codex', params, attempt.signal)
      stopWaiting()
      const contentType = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()
      if (!response.ok || !response.body || contentType !== 'text/event-stream') throw new Error('无法打开 Codex 实时同步。')
      attempt.signal.throwIfAborted()
      if (await changeMode?.('connecting', attempt.signal) === false) throw new Error('无法初始化 Codex 实时投影。')
      attempt.signal.throwIfAborted()
      const bytes = response.body.pipeThrough(new TransformStream({
        transform(chunk, stream) {
          // 大帧可能跨多个网络块。只在等待网络时按收到的字节续期，投影耗时不计入空闲。
          if (idleTimer !== undefined) waitForBytes()
          stream.enqueue(chunk)
        },
      }))
      const frames = bytes.pipeThrough(new TextDecoderStream()).pipeThrough(new EventSourceParserStream())
      waitForBytes()
      for await (const { event, data, id } of frames) {
        stopWaiting()
        attempt.signal.throwIfAborted()
        if (event === 'watch-restart') {
          restart = true
          break
        }
        if (event === 'history-checkpoint') {
          // 只有先前帧成功投影并保存检查点后，后续连接才可以从这里续读。
          const cursor = id ?? ''
          if (await checkpoint?.(cursor, attempt.signal) === false) break
          attempt.signal.throwIfAborted()
          if (cursor) params.set('itemCursor', cursor)
          else params.delete('itemCursor')
        } else if (event === undefined || event === 'message') {
          if (await receive(JSON.parse(data), attempt.signal) === false) break
        }
        attempt.signal.throwIfAborted()
        waitForBytes()
      }
    } catch {
      // 网络和投影失败都从最后成功应用的检查点恢复。
    } finally {
      stopWaiting()
      attempt.abort()
      connection = undefined
    }

    if (signal.aborted) return
    if (restart) {
      // Host 主动切换历史源时，沿用最后成功应用的游标立即建立观察。
      void connect()
      return
    }
    retryTimer = setTimeout(connect, retryDelayMs)
    // 首次断开可补读 HTTP 历史。让补读跟随观察器，避免上一次连接终止时取消补读。
    await changeMode?.('disconnected', signal)
  }

  signal.addEventListener('abort', () => {
    clearTimeout(retryTimer)
    connection?.abort()
  }, { once: true })
  void connect()
}
