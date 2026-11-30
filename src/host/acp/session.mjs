import { createHash, randomUUID } from 'node:crypto'
import { methods } from '@agentclientprotocol/sdk'
import { AcpHostError, publicAcpError } from './transport.mjs'

const cancelled = { outcome: 'cancelled' }

function contentDigest(content) {
  return createHash('sha256').update(JSON.stringify(content)).digest('hex')
}

function canResumeSession(capabilities) {
  return Boolean(capabilities.loadSession || capabilities.sessionCapabilities?.resume != null)
}

export function acpSessionInfo({ sessionId, cwd, title, updatedAt }) {
  return { sessionId, cwd, ...(title != null && { title }), ...(updatedAt != null && { updatedAt }) }
}

/** 保存单个 Agent 会话的展示状态和本 Host 已接收的提交 ID。历史重连后以原生重放为准。 */
export class AcpSession {
  info
  transport
  created = false
  recoveryGeneration = 0
  #canReopen = false
  #status = 'opening'
  #revision = 0
  #log = []
  #running
  #opening
  #error
  #configOptions = []
  #configRevision = 0
  #configQueue = Promise.resolve()
  #receipts = new Map()
  #permissions = new Map()
  #listeners = new Set()
  #onTurnEnded

  constructor(info, onTurnEnded) {
    this.info = acpSessionInfo(info)
    this.#onTurnEnded = onTurnEnded
  }

  get running() {
    return this.#running !== undefined
  }

  get snapshot() {
    return {
      info: this.info, status: this.#status, revision: this.#revision, log: this.#log,
      permissions: Array.from(this.#permissions.values(), ({ view }) => view),
      configOptions: this.#configOptions, acceptedRequestIds: Array.from(this.#receipts.keys()),
      ...(this.#error && { error: this.#error }),
    }
  }

  subscribe(notify) {
    this.#listeners.add(notify)
    return () => this.#listeners.delete(notify)
  }

  #publish() {
    this.#revision++
    for (const listener of this.#listeners) listener()
  }

  #setInfo({ title = this.info.title, updatedAt }) {
    const incomingTime = Date.parse(updatedAt)
    // 原生目录可能晚于会话流写入，仅采纳至少同样新的时间。
    if (Number.isNaN(incomingTime) || incomingTime < Date.parse(this.info.updatedAt)) updatedAt = this.info.updatedAt
    const info = acpSessionInfo({ ...this.info, title, updatedAt })
    if (info.title === this.info.title && info.updatedAt === this.info.updatedAt) return false
    this.info = info
    return true
  }

  updateInfo(info) {
    if (this.#setInfo(info)) this.#publish()
  }

  #recordActivity(time) {
    this.#setInfo({ updatedAt: new Date(time).toISOString() })
  }

  #appendTurnActivity(entry) {
    const time = Date.now()
    this.#recordActivity(time)
    this.#log.push({ ...entry, time })
  }

  useNewSession(transport, response, capabilities) {
    this.transport = transport
    this.created = true
    this.#recordActivity(Date.now())
    this.#ready(response, capabilities)
  }

  #ready(response, capabilities, configRevision = this.#configRevision) {
    if (response?.configOptions || configRevision === this.#configRevision) {
      this.#configOptions = response?.configOptions ?? []
      this.#configRevision++
    }
    this.#status = 'idle'
    this.#canReopen = canResumeSession(capabilities)
    this.#error = undefined
    this.#publish()
  }

  /** 并发打开共享同一次 load 或 resume。只在成功完成回放后替换当前历史。 */
  open(transport) {
    if (this.#opening?.transport === transport) return this.#opening.promise
    if (this.transport === transport && this.#status !== 'unavailable') return
    this.transport = transport
    this.#status = 'opening'
    this.#error = undefined
    const opening = { transport }
    opening.promise = this.#attach(opening).finally(() => {
      if (this.#opening === opening) this.#opening = undefined
    })
    this.#opening = opening
    this.#publish()
    return opening.promise
  }

  async #attach(opening) {
    const { transport } = opening
    const configRevision = this.#configRevision
    try {
      const capabilities = await transport.ready
      transport.signal.throwIfAborted()
      const { sessionId, cwd } = this.info
      const input = { sessionId, cwd, mcpServers: [] }
      let response
      if (capabilities.loadSession) {
        opening.replay = []
        response = await transport.agent.request(methods.agent.session.load, input)
        transport.signal.throwIfAborted()
        this.#log = opening.replay
        opening.replay = undefined
      } else if (capabilities.sessionCapabilities?.resume != null) {
        response = await transport.agent.request(methods.agent.session.resume, input)
        transport.signal.throwIfAborted()
      } else {
        this.#canReopen = false
        throw new AcpHostError('此 ACP Agent 无法从新连接打开已有会话。', 409)
      }
      this.#ready(response, capabilities, configRevision)
    } catch (error) {
      const failure = publicAcpError(error)
      if (this.transport === transport) this.#unavailable(failure.message)
      throw failure
    }
  }

  update(update) {
    const infoChanged = update.sessionUpdate === 'session_info_update' && this.#setInfo(update)
    if (update.sessionUpdate === 'config_option_update') {
      this.#configOptions = update.configOptions
      this.#configRevision++
    }
    const historical = this.#opening?.replay
    const replay = historical !== undefined
    const entries = historical ?? this.#log
    const time = Date.now()
    if (!replay && this.#running) this.#recordActivity(time)
    entries.push({ kind: 'update', time, replay, update })
    if (!replay || infoChanged) this.#publish()
  }

  #unavailable(message) {
    this.transport = undefined
    this.#status = 'unavailable'
    this.#error = message
    if (this.#running) {
      this.#running = undefined
      this.#appendTurnActivity({ kind: 'done', error: 'ACP 连接已断开，无法确认上次提交是否完成。' })
    }
    this.cancelPermissions(false)
    this.#publish()
  }

  disconnect(error, retired = false) {
    const failure = publicAcpError(error)
    if (retired || (this.#canReopen && failure.status !== 403)) this.recoveryGeneration++
    const withoutResume = !this.#canReopen && (this.#status === 'idle' || this.#status === 'running')
    this.#unavailable(withoutResume && !retired ? '此 ACP Agent 无法从新连接打开已有会话。' : failure.message)
  }

  receipt(requestId, content) {
    const recorded = this.#receipts.get(requestId)
    if (recorded === undefined) return false
    if (recorded !== contentDigest(content)) throw new AcpHostError('ACP 提交 ID 已经用于不同的内容。', 409)
    return true
  }

  /** 登记回执后再调用原生协议。连接不明时保留回执并等用户重开原生历史。 */
  prompt(requestId, content) {
    if (this.receipt(requestId, content)) return
    if (this.#status !== 'idle') throw new AcpHostError('当前 ACP 会话正在运行或尚未就绪。', 409)
    const transport = this.transport
    transport.signal.throwIfAborted()
    const { sessionId } = this.info
    this.#receipts.set(requestId, contentDigest(content))
    this.#appendTurnActivity({ kind: 'prompt', requestId, content })
    const running = { cancelling: false }
    this.#running = running
    this.#status = 'running'
    this.#publish()
    const done = result => {
      if (this.transport !== transport || this.#running !== running) return
      this.#running = undefined
      this.#appendTurnActivity({ kind: 'done', ...result })
      this.#status = 'idle'
      this.cancelPermissions(false)
      this.#publish()
      this.#onTurnEnded()
    }
    void transport.agent.request(methods.agent.session.prompt, { sessionId, prompt: content }).then(
      result => done({ stopReason: result.stopReason }),
      error => done({ error: publicAcpError(error).message }),
    )
  }

  requestPermission({ toolCall, options }, signal) {
    if (signal.aborted || !this.#running || this.#running.cancelling) return { outcome: cancelled }
    const requestId = randomUUID()
    const { promise, resolve } = Promise.withResolvers()
    const abort = () => settle(cancelled)
    const settle = (outcome, publish = true) => {
      if (!this.#permissions.delete(requestId)) return
      signal.removeEventListener('abort', abort)
      resolve({ outcome })
      if (publish) this.#publish()
    }
    this.#permissions.set(requestId, { view: { requestId, toolCall, options }, settle })
    signal.addEventListener('abort', abort, { once: true })
    this.#publish()
    return promise
  }

  settlePermission(requestId, optionId) {
    const pending = this.#permissions.get(requestId)
    if (!pending) throw new AcpHostError('ACP 审批已结束。', 404)
    if (optionId === undefined) pending.settle(cancelled)
    else if (pending.view.options.some(option => option.optionId === optionId)) pending.settle({ outcome: 'selected', optionId })
    else throw new AcpHostError('请选择 Agent 提供的审批选项。', 400)
  }

  cancelPermissions(publish = true) {
    const pending = this.#permissions.size > 0
    for (const { settle } of this.#permissions.values()) settle(cancelled, false)
    if (publish && pending) this.#publish()
  }

  async cancel() {
    const running = this.#running
    if (!running || running.cancelling) return
    const transport = this.transport
    running.cancelling = true
    try {
      await transport.agent.notify(methods.agent.session.cancel, { sessionId: this.info.sessionId })
      if (this.#running === running) this.cancelPermissions()
    } catch (error) {
      running.cancelling = false
      throw error
    }
  }

  configure(configId, value) {
    const transport = this.transport
    const operation = this.#configQueue.then(() => this.#configure(transport, configId, value))
    this.#configQueue = operation.catch(() => {})
    return operation
  }

  async #configure(transport, configId, value) {
    if (!transport || this.transport !== transport) throw new AcpHostError('ACP Agent 连接已断开。', 503)
    const option = this.#configOptions.find(option => option.id === configId)
    if (!option) throw new AcpHostError('Agent 未提供此配置项。', 400)
    if (option.type === 'boolean' ? typeof value !== 'boolean' : typeof value !== 'string') {
      throw new AcpHostError('ACP 配置值类型不符。', 400)
    }
    const revision = this.#configRevision
    const response = await transport.agent.request(methods.agent.session.setConfigOption, {
      sessionId: this.info.sessionId, configId, value, ...(option.type === 'boolean' && { type: 'boolean' }),
    })
    if (this.transport === transport && this.#configRevision === revision) {
      this.#configOptions = response.configOptions
      this.#configRevision++
      this.#publish()
    }
  }
}
