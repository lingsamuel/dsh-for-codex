import { DatabaseSync } from 'node:sqlite'
import { historyIndexLocation, watchNativeFiles } from './history-watch.mjs'

function observeHistoryActivity(database, since) {
  const subscribers = new Set()
  const recent = new Map()
  let checkpoints = new Map()
  let watch

  function read() {
    try {
      using db = new DatabaseSync(database, { readOnly: true })
      // 投影游标和条目来自同一次原生事务。只检查游标推进的会话，并只读取追加区间的消息时间。
      db.exec('BEGIN')
      const rows = db.prepare(`SELECT thread_id AS id, next_rollout_ordinal AS ordinal
        FROM thread_history_projection_state`).all()
      const next = new Map(rows.map(({ id, ordinal }) => [id, ordinal]))
      // 回复可能在开始观察前已生成，直到结束才进入持久化索引。旧索引只有条目时间。
      const hasCompletion = db.prepare("SELECT 1 FROM pragma_table_info('thread_items') WHERE name = 'completed_at_ms'").get()
      const messageTime = hasCompletion ? 'COALESCE(completed_at_ms, created_at_ms)' : 'created_at_ms'
      const newestMessage = db.prepare(`SELECT MAX(${messageTime}) AS time FROM thread_items
        WHERE thread_id = ? AND rollout_ordinal >= ? AND rollout_ordinal < ? AND ${messageTime} >= ?
        AND item_type IN ('userMessage', 'agentMessage')`)
      const latestMessage = db.prepare(`SELECT ${messageTime} AS time FROM thread_items
        WHERE thread_id = ? AND item_type IN ('userMessage', 'agentMessage') ORDER BY rollout_ordinal DESC LIMIT 1`)
      const entries = []
      for (const [id, ordinal] of next) {
        const previous = checkpoints.get(id)
        if (previous !== undefined && ordinal <= previous) continue
        // 首次接通也要检查目录读完后已落盘的消息。回填旧历史只推进游标。
        const message = previous === undefined ? latestMessage.get(id) : newestMessage.get(id, previous, ordinal, since)
        if (message?.time >= since && message.time > (recent.get(id) ?? 0)) entries.push([id, message.time])
      }
      checkpoints = next
      for (const [id, time] of entries) recent.set(id, time)
      return entries
    } catch {
      // 索引首次创建、升级或暂不可读时保留检查点，下一次落盘继续核对。
      return []
    }
  }

  return function subscribe(publish, signal) {
    if (!watch) {
      watch = new AbortController()
      let timer
      let retryTimer
      let files
      function notify() {
        const entries = read()
        if (entries.length) for (const send of subscribers) send({ type: 'activity', entries })
      }
      function scheduleRead() {
        timer ??= setTimeout(() => {
          timer = undefined
          notify()
        }, 120).unref()
      }
      function retry() {
        files.abort()
        retryTimer ??= setTimeout(() => {
          retryTimer = undefined
          bindFiles()
          notify()
        }, 1000).unref()
      }
      function bindFiles() {
        files = new AbortController()
        if (!watchNativeFiles([database, `${database}-wal`], scheduleRead, files.signal, retry)) retry()
      }
      bindFiles()
      watch.signal.addEventListener('abort', () => {
        files.abort()
        clearTimeout(timer)
        clearTimeout(retryTimer)
      }, { once: true })
      read()
    }
    subscribers.add(publish)
    signal.addEventListener('abort', () => {
      subscribers.delete(publish)
      if (subscribers.size) return
      watch.abort()
      watch = undefined
    }, { once: true })
    // 没有浏览器连接时停止文件监听。保留上次检查点，下次连接先补齐遗漏的追加。
    if (recent.size) publish({ type: 'activity', entries: [...recent] })
  }
}

/** 为同一原生历史索引共享一次只读活动监听，侧栏无需加载会话正文。 */
export function createCatalogActivityMonitor() {
  const since = Date.now()
  const observers = new Map()
  return function watchCatalogActivity(sqliteHome, publish, signal) {
    const { database } = historyIndexLocation(undefined, sqliteHome)
    if (!database || signal.aborted) return
    if (!observers.has(database)) observers.set(database, observeHistoryActivity(database, since))
    observers.get(database)(publish, signal)
  }
}
