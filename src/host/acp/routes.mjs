import { isAbsolute } from 'node:path'
import { methods } from '@agentclientprotocol/sdk'
import { acpAgentMetadata } from '../acp-configuration.mjs'
import { AcpSession, acpSessionInfo } from './session.mjs'
import { AcpHostError, openAcpTransport, publicAcpError } from './transport.mjs'

const prefix = '/api/acp/'
const encoder = new TextEncoder()

function json(value, status = 200) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } })
}

function required(value, message) {
  if (typeof value !== 'string' || !value.trim()) throw new AcpHostError(message, 400)
  return value
}

function directory(value) {
  if (typeof value !== 'string' || !isAbsolute(value)) throw new AcpHostError('请选择绝对路径的工作目录。', 400)
  return value
}

function sessionStream(session, signal) {
  let dispose
  let flush
  return new Response(new ReadableStream({
    start(controller) {
      if (signal.aborted) {
        controller.close()
        return
      }
      let sentRevision = -1
      const generation = session.recoveryGeneration
      flush = () => {
        const reconnect = generation !== session.recoveryGeneration
        if (!reconnect && controller.desiredSize <= 0) return
        const snapshot = session.snapshot
        if (sentRevision === snapshot.revision) return
        sentRevision = snapshot.revision
        // 掉线帧须送达并结束当前流，即使读端尚未取完上个快照。
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(snapshot)}\n\n`))
        if (reconnect) close()
      }
      const close = () => { dispose(); controller.close() }
      const unsubscribe = session.subscribe(flush)
      const heartbeat = setInterval(() => {
        if (controller.desiredSize > 0) controller.enqueue(encoder.encode(': heartbeat\n\n'))
      }, 20_000)
      heartbeat.unref()
      dispose = () => {
        unsubscribe()
        clearInterval(heartbeat)
        signal.removeEventListener('abort', close)
      }
      signal.addEventListener('abort', close, { once: true })
      flush()
    },
    pull() { flush?.() },
    cancel() { dispose?.() },
  }), { headers: {
    'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no',
  } })
}

function createAgent(config, ownerSignal, subprocess) {
  const records = new Map()
  const discovered = new Map()
  let current

  function connect() {
    if (current && !current.signal.aborted) return current
    const transport = openAcpTransport(subprocess, config, ownerSignal, ({ sessionId, update }) => {
      const session = records.get(sessionId)
      if (session?.transport === transport) session.update(update)
    }, (params, signal) => {
      const session = records.get(params.sessionId)
      if (session?.transport === transport) return session.requestPermission(params, signal)
      return { outcome: { outcome: 'cancelled' } }
    })
    current = transport
    current.signal.addEventListener('abort', () => {
      for (const session of records.values()) {
        if (session.transport === transport) session.disconnect(transport.signal.reason)
      }
      if (current === transport) current = undefined
    }, { once: true })
    return transport
  }

  function session(sessionId, cwd) {
    const existing = records.get(sessionId)
    const known = existing?.info ?? discovered.get(sessionId)
    if (known && cwd !== undefined && cwd !== known.cwd) throw new AcpHostError('工作目录与 ACP 会话不匹配。', 409)
    if (existing) return existing
    const created = new AcpSession(known ?? { sessionId, cwd: directory(cwd) })
    records.set(sessionId, created)
    return created
  }

  async function list(cwd, signal) {
    const transport = connect()
    const capabilities = await transport.ready
    const sessions = new Map()
    if (capabilities.sessionCapabilities?.list != null) {
      const cursors = new Set()
      let cursor
      do {
        signal.throwIfAborted()
        const page = await transport.agent.request(methods.agent.session.list, {
          ...(cwd !== undefined && { cwd }), ...(cursor && { cursor }),
        }, { cancellationSignal: signal })
        for (const row of page.sessions) {
          const info = acpSessionInfo(row)
          discovered.set(info.sessionId, info)
          if (!sessions.has(info.sessionId)) sessions.set(info.sessionId, info)
          records.get(info.sessionId)?.updateInfo(info)
        }
        cursor = page.nextCursor
        if (cursors.has(cursor)) throw new AcpHostError('ACP Agent 返回了重复的会话分页游标。')
        if (cursor) cursors.add(cursor)
      } while (cursor)
    }
    for (const record of records.values()) {
      if (record.created && (cwd === undefined || cwd === record.info.cwd)) {
        sessions.set(record.info.sessionId, record.info)
      }
    }
    return { sessions: Array.from(sessions.values()), capabilities }
  }

  async function create(cwd, signal) {
    const transport = connect()
    const capabilities = await transport.ready
    signal.throwIfAborted()
    // 一旦发送 session/new，即使浏览器断开也保留 Agent 创建成功的原生会话。
    const response = await transport.agent.request(methods.agent.session.new, { cwd, mcpServers: [] })
    const record = session(response.sessionId, cwd)
    transport.signal.throwIfAborted()
    record.useNewSession(transport, response, capabilities)
    return record.info
  }

  return { session, create, list, open: record => record.open(connect()) }
}

/** 只公布 Host 配置的 Agent 名称及原生 ACP 操作，通过 DSH 的同源路由注册。 */
export function createAcpRoutes(agents, ownerSignal, subprocess) {
  const runtimes = new Map(agents.map(configuration => [configuration.id, createAgent(configuration, ownerSignal, subprocess)]))
  const summaries = acpAgentMetadata(agents)
  function agent(id) {
    const runtime = runtimes.get(id)
    if (!runtime) throw new AcpHostError('未找到此 ACP Agent。', 404)
    return runtime
  }

  function route(path, method, operation) {
    return {
      path: prefix + path, methods: [method], requestBody: 'buffered',
      async fetch(request) {
        const signal = AbortSignal.any([ownerSignal, request.signal])
        try {
          signal.throwIfAborted()
          return await operation(request, signal)
        } catch (error) {
          const failure = publicAcpError(error)
          return json({ error: failure.message }, failure.status)
        }
      },
    }
  }

  return [
    route('agents', 'GET', () => json({ agents: summaries })),
    route('sessions', 'GET', async (request, signal) => {
      const query = new URL(request.url).searchParams
      const cwd = query.get('cwd')
      return json(await agent(query.get('agentId')).list(cwd === null ? undefined : directory(cwd), signal))
    }),
    route('watch', 'GET', (request, signal) => {
      const query = new URL(request.url).searchParams
      const source = agent(query.get('agentId'))
      const record = source.session(required(query.get('sessionId'), '缺少 ACP 会话 ID。'), query.get('cwd') ?? undefined)
      try {
        Promise.resolve(source.open(record)).catch(() => { /* 会话状态已经记录协议失败。 */ })
      } catch (error) {
        // spawn 同步错误也要转为会话状态，保留已打开的 SSE。
        record.disconnect(error)
      }
      return sessionStream(record, signal)
    }),
    route('action', 'POST', async (request, signal) => {
      const { agentId, action, sessionId, cwd, content, requestId, optionId, configId, value } =
        await request.json().catch(() => null) ?? {}
      const source = agent(agentId)
      if (action === 'new') return json({ session: await source.create(directory(cwd), signal) })
      const record = source.session(required(sessionId, '缺少 ACP 会话 ID。'), cwd)
      switch (action) {
        case 'prompt':
          required(requestId, '缺少 ACP 提交 ID。')
          if (!Array.isArray(content) || !content.length
            || content.some(block => typeof block?.type !== 'string')) throw new AcpHostError('缺少有效的 ACP 输入。', 400)
          if (!record.receipt(requestId, content)) {
            await source.open(record)
            signal.throwIfAborted()
            record.prompt(requestId, content)
          }
          break
        case 'permission':
          record.settlePermission(required(requestId, '缺少 ACP 审批 ID。'), optionId ?? undefined)
          break
        case 'cancel':
          await record.cancel()
          break
        case 'config':
          await source.open(record)
          await record.configure(required(configId, '缺少 ACP 配置项 ID。'), value)
          break
        default:
          throw new AcpHostError('未知的 ACP 操作。', 400)
      }
      return json({ accepted: true })
    }),
  ]
}
