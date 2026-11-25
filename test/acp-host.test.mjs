import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import { LocalSubprocessRuntime } from '@deepseek-ai/dsh-subprocess-local'
import { createAcpRoutes } from '../src/host/acp/routes.mjs'

const cwd = process.cwd()

// 夹具从真正的 ACP SDK Agent 启动。跨进程日志核对浏览器重试是否重复发送了原生请求。
async function fixture() {
  const { agent, methods, ndJsonStream, PROTOCOL_VERSION, RequestError } = await import('@agentclientprotocol/sdk')
  const { appendFileSync } = await import('node:fs')
  const { Writable, Readable } = await import('node:stream')
  const { ACP_FIXTURE_LOG: file, ACP_FIXTURE_CAPABILITIES: capabilityMode, ACP_FIXTURE_SECRET: secret } = process.env
  const record = (method, params = {}) => appendFileSync(file, JSON.stringify({ method, ...params }) + '\n')
  record('spawn', { pid: process.pid, ambientCredential: Object.hasOwn(process.env, 'ACP_FIXTURE_AMBIENT_TOKEN'),
    explicitCredential: secret === 'private-value-that-must-not-appear' })
  let thinking = 'low'
  let trace = false
  const configOptions = () => [{
    id: 'thinking', name: 'Thinking', category: 'thought_level', type: 'select', currentValue: thinking,
    options: [{ group: 'levels', name: 'Levels', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] }],
  }, {
    id: 'trace', name: 'Trace', type: 'boolean', currentValue: trace,
  }]
  const reply = (client, sessionId, sessionUpdate, text) => client.notify(methods.client.session.update, {
    sessionId, update: { sessionUpdate, content: { type: 'text', text } },
  })
  const permissions = [
    { optionId: 'allow-native', name: 'Allow', kind: 'allow_once' },
    { optionId: 'reject-native', name: 'Reject', kind: 'reject_once' },
  ]
  const cancelled = new Set()
  const app = agent()
    .onRequest(methods.agent.initialize, ({ params }) => {
      record('initialize', params)
      const agentCapabilities = capabilityMode === 'partial' ? {}
        : { ...(capabilityMode !== 'resume' && { loadSession: true }), sessionCapabilities: { list: {}, resume: {} } }
      return { protocolVersion: PROTOCOL_VERSION, agentCapabilities }
    })
    .onRequest(methods.agent.session.list, ({ params }) => {
      record('list', params)
      if (capabilityMode === 'partial') throw new Error(secret)
      return params.cursor ? {
        sessions: [{ sessionId: 'next-page', cwd: params.cwd ?? process.cwd() }],
      } : {
        sessions: [{ sessionId: 'existing', cwd: params.cwd ?? process.cwd(), title: 'CLI session' }], nextCursor: 'next',
      }
    })
    .onRequest(methods.agent.session.new, ({ params }) => {
      record('new', params)
      return { sessionId: 'new-native', configOptions: configOptions() }
    })
    .onRequest(methods.agent.session.load, async ({ params, client }) => {
      record('load', params)
      if (capabilityMode === 'auth') throw RequestError.authRequired(undefined, secret)
      if (capabilityMode !== 'full') throw new Error(secret)
      await reply(client, params.sessionId, 'user_message_chunk', 'previous prompt')
      await reply(client, params.sessionId, 'agent_message_chunk', 'previous answer')
      return { configOptions: configOptions() }
    })
    .onRequest(methods.agent.session.resume, ({ params }) => {
      record('resume', params)
      return { configOptions: configOptions() }
    })
    .onRequest(methods.agent.session.setConfigOption, ({ params }) => {
      record('config', params)
      if (params.configId === 'thinking') thinking = params.value
      else trace = params.value
      return { configOptions: configOptions() }
    })
    .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
      const { sessionId, prompt } = params
      const text = prompt[0].text
      record('prompt', { sessionId, text })
      if (text === 'disconnect') {
        process.stderr.write(secret)
        process.exit(5)
      }
      if (text === 'fail') throw new Error(secret)
      if (text === 'approval') {
        await client.notify(methods.client.session.update, { sessionId, update: {
          sessionUpdate: 'tool_call', toolCallId: 'tool-1', title: 'Run fixture tool', status: 'pending',
        } })
        const { outcome } = await client.request(methods.client.session.requestPermission, {
          sessionId, toolCall: { toolCallId: 'tool-1', title: 'Run fixture tool' }, options: permissions,
        })
        record('permission', { sessionId, outcome })
        if (cancelled.delete(sessionId) || outcome.outcome === 'cancelled') return { stopReason: 'cancelled' }
        await reply(client, sessionId, 'agent_message_chunk', outcome.optionId)
      } else {
        await reply(client, sessionId, 'agent_message_chunk', text)
      }
      return { stopReason: 'end_turn' }
    })
    .onNotification(methods.agent.session.cancel, ({ params }) => {
      cancelled.add(params.sessionId)
      record('cancel', params)
    })
  await app.connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin))).closed
}

async function host(t, capabilities = 'full') {
  await mkdir('.runtime', { recursive: true })
  const directory = await mkdtemp(join('.runtime', 'acp-host-test-'))
  const file = join(process.cwd(), directory, 'messages.jsonl')
  const secret = 'private-value-that-must-not-appear'
  const owner = new AbortController()
  const ctx = new Context()
  const subprocess = new LocalSubprocessRuntime(ctx)
  const previousCredential = process.env.ACP_FIXTURE_AMBIENT_TOKEN
  process.env.ACP_FIXTURE_AMBIENT_TOKEN = 'synthetic-ambient-value'
  t.after(() => {
    if (previousCredential === undefined) delete process.env.ACP_FIXTURE_AMBIENT_TOKEN
    else process.env.ACP_FIXTURE_AMBIENT_TOKEN = previousCredential
  })
  const routes = createAcpRoutes([{ id: 'fixture', name: 'Fixture Agent', command: process.execPath,
    args: ['--input-type=module', '--eval', `(${fixture.toString()})()`],
    env: { ACP_FIXTURE_LOG: file, ACP_FIXTURE_SECRET: secret, ACP_FIXTURE_CAPABILITIES: capabilities },
  }], owner.signal, subprocess)
  async function messages() {
    const text = await readFile(file, 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error
      return ''
    })
    return text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  }
  t.after(async () => {
    owner.abort()
    try {
      await ctx.fiber.dispose()
      const processes = (await messages()).filter(({ method }) => method === 'spawn').map(({ pid }) => pid)
      for (const pid of processes) {
        const expires = Date.now() + 2_000
        while (true) {
          try { process.kill(pid, 0) } catch (error) {
            if (error.code !== 'ESRCH') throw error
            break
          }
          assert.ok(Date.now() < expires, '关闭 Host 后应回收 Agent 进程')
          await delay(10)
        }
      }
    } finally {
      await rm(directory, { recursive: true })
    }
  })
  async function fetch(path, search, options) {
    const route = routes.find(route => route.path === '/api/acp/' + path)
    const url = new URL(route.path, 'http://localhost')
    url.search = new URLSearchParams(search).toString()
    return route.fetch(new Request(url, options))
  }
  async function json(path, search) {
    const response = await fetch(path, search)
    assert.equal(response.status, 200)
    return response.json()
  }
  async function action(input, status = 200) {
    const response = await fetch('action', {}, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: 'fixture', ...input }) })
    assert.equal(response.status, status)
    return response.json()
  }
  async function watch(sessionId) {
    const response = await fetch('watch', { agentId: 'fixture', sessionId, cwd }, { signal: owner.signal })
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type'), /^text\/event-stream/)
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    let buffer = ''
    t.after(() => reader.cancel())
    const until = async predicate => {
      while (true) {
        const end = buffer.indexOf('\n\n')
        if (end !== -1) {
          const frame = buffer.slice(0, end)
          buffer = buffer.slice(end + 2)
          if (!frame.startsWith('data: ')) continue
          const snapshot = JSON.parse(frame.slice(6))
          if (predicate(snapshot)) return snapshot
        } else {
          const { done, value } = await reader.read()
          assert.equal(done, false, '会话流关闭前应收到所等的状态')
          buffer += value
        }
      }
    }
    until.closed = async () => (await reader.read()).done
    return until
  }
  return { action, json, watch, messages, secret }
}

const prompt = (sessionId, requestId, text) => ({ action: 'prompt', sessionId, requestId, content: [{ type: 'text', text }] })
const finished = count => state => state.log.filter(entry => entry.kind === 'done').length === count

test('无可选能力时保持已建会话可用，配置仅在 Host 持有', { timeout: 7_000 }, async t => {
  const { action, json, watch, messages, secret } = await host(t, 'partial')
  assert.deepEqual(await json('agents'), { agents: [{ id: 'fixture', name: 'Fixture Agent' }] })
  assert.deepEqual(await messages(), [])
  assert.deepEqual(await json('sessions', { agentId: 'fixture' }), { sessions: [], capabilities: {} })
  const { session } = await action({ action: 'new', cwd })
  assert.equal(session.sessionId, 'new-native')
  assert.equal(session.cwd, cwd)
  assert.deepEqual(await json('sessions', { agentId: 'fixture', cwd }), { sessions: [session], capabilities: {} })
  const until = await watch(session.sessionId)
  await until(state => state.status === 'idle')
  await action(prompt(session.sessionId, 'web-1', 'new prompt'))
  const result = await until(finished(1))
  assert.deepEqual(result.log.map(event => event.kind), ['prompt', 'update', 'done'])
  assert.equal(result.log[1].update.content.text, 'new prompt')
  assert.equal(result.log[1].replay, false)
  assert.equal(result.log[2].stopReason, 'end_turn')
  await action(prompt(session.sessionId, 'web-2', 'fail'))
  const failed = await until(finished(2))
  assert.ok(failed.log.at(-1).error)
  assert.equal(JSON.stringify(failed).includes(secret), false)
  const [spawn, ...operations] = await messages()
  assert.deepEqual([spawn.ambientCredential, spawn.explicitCredential], [false, true])
  assert.deepEqual([spawn.method, ...operations.map(event => event.method)], ['spawn', 'initialize', 'new', 'prompt', 'prompt'])
  await action(prompt(session.sessionId, 'web-3', 'disconnect'))
  const lost = await until(state => state.status === 'unavailable')
  assert.match(lost.error, /无法从新连接打开已有会话/)
  assert.equal(await Promise.race([until.closed(), delay(60, false)]), false)
})

test('分页发现并重放原始会话，审批和取消送回同一个 Agent', { timeout: 7_000 }, async t => {
  const { action, json, watch, messages } = await host(t)
  const { sessions, capabilities } = await json('sessions', { agentId: 'fixture' })
  assert.equal(capabilities.loadSession, true)
  assert.deepEqual(sessions.map(row => row.sessionId), ['existing', 'next-page'])
  const until = await watch('existing')
  const opened = await until(state => state.status === 'idle')
  assert.equal(opened.info.title, 'CLI session')
  assert.deepEqual(opened.log.map(entry => [entry.kind, entry.replay, entry.update.content.text]), [
    ['update', true, 'previous prompt'], ['update', true, 'previous answer'],
  ])
  await action({ action: 'config', sessionId: 'existing', configId: 'thinking', value: 'high' })
  const configured = await until(state => state.configOptions[0]?.currentValue === 'high')
  assert.equal(configured.configOptions[0].options[0].group, 'levels')
  await action({ action: 'config', sessionId: 'existing', configId: 'trace', value: true })
  const toggled = await until(state => state.configOptions[1]?.currentValue === true)
  assert.equal(toggled.configOptions[0].currentValue, 'high')

  for (const [index, optionId] of ['allow-native', 'reject-native', undefined, undefined].entries()) {
    const input = prompt('existing', `web-${index}`, 'approval')
    const receipts = await Promise.all([action(input), action(input)])
    assert.deepEqual(receipts, [{ accepted: true }, { accepted: true }])
    const pending = await until(state => state.permissions.length === 1)
    const [{ requestId, options }] = pending.permissions
    assert.deepEqual(options.map(option => option.optionId), ['allow-native', 'reject-native'])
    if (index === 0) await action({ action: 'permission', sessionId: 'existing', requestId, optionId: 'invalid' }, 400)
    if (index === 3) await action({ action: 'cancel', sessionId: 'existing' })
    else await action({ action: 'permission', sessionId: 'existing', requestId, optionId })
    const result = await until(finished(index + 1))
    assert.equal(result.log.at(-1).stopReason, optionId ? 'end_turn' : 'cancelled')
    assert.equal(result.permissions.length, 0)
  }
  // SDK 的通知写入断言以 Agent 读到通知为准。轮次结束先于夹具记录时继续等这条记录。
  const deadline = Date.now() + 2_000
  let received = await messages()
  while (!received.some(event => event.method === 'cancel') && Date.now() < deadline) {
    await delay(10)
    received = await messages()
  }
  assert.deepEqual(received.filter(event => event.method === 'list').map(event => event.cursor), [undefined, 'next'])
  assert.deepEqual(received.find(event => event.method === 'load'), { method: 'load', sessionId: 'existing', cwd, mcpServers: [] })
  assert.deepEqual(received.filter(event => event.method === 'config'), [
    { method: 'config', sessionId: 'existing', configId: 'thinking', value: 'high' },
    { method: 'config', sessionId: 'existing', configId: 'trace', value: true, type: 'boolean' },
  ])
  assert.equal(received.filter(event => event.method === 'prompt').length, 4)
  assert.deepEqual(received.filter(event => event.method === 'permission').map(event => event.outcome), [
    { outcome: 'selected', optionId: 'allow-native' }, { outcome: 'selected', optionId: 'reject-native' },
    { outcome: 'cancelled' }, { outcome: 'cancelled' },
  ])
  assert.deepEqual(received.find(event => event.method === 'cancel'), { method: 'cancel', sessionId: 'existing' })
})

test('仅有续接能力时使用原始会话 ID，历史保持为空', { timeout: 7_000 }, async t => {
  const { action, json, watch, messages } = await host(t, 'resume')
  const { sessions } = await json('sessions', { agentId: 'fixture' })
  const [{ sessionId }] = sessions
  const until = await watch(sessionId)
  const opened = await until(state => state.status === 'idle')
  assert.deepEqual(opened.log, [])
  await action(prompt(sessionId, 'resume-1', 'next input'))
  const result = await until(finished(1))
  assert.equal(result.log[1].update.content.text, 'next input')
  const received = await messages()
  assert.deepEqual(received.find(event => event.method === 'resume'), { method: 'resume', sessionId, cwd, mcpServers: [] })
  assert.equal(received.some(event => event.method === 'load' || event.method === 'new'), false)
})

test('初次打开的认证错误保留可见状态，无需反复启动 Agent', { timeout: 7_000 }, async t => {
  const { watch, messages, secret } = await host(t, 'auth')
  const until = await watch('existing')
  const failed = await until(state => state.status === 'unavailable')
  assert.match(failed.error, /完成登录/)
  assert.equal(JSON.stringify(failed).includes(secret), false)
  assert.equal(await Promise.race([until.closed(), delay(60, false)]), false)
  assert.deepEqual((await messages()).map(({ method }) => method), ['spawn', 'initialize', 'load'])
})

test('断线保留请求回执，重开只重放 Agent 原生历史', { timeout: 7_000 }, async t => {
  const { action, watch, messages, secret } = await host(t)
  const until = await watch('existing')
  await until(state => state.status === 'idle')
  const input = prompt('existing', 'stable-request', 'disconnect')
  assert.deepEqual(await action(input), { accepted: true })
  const lost = await until(state => state.status === 'unavailable')
  assert.ok(lost.error)
  assert.equal(JSON.stringify(lost).includes(secret), false)
  assert.equal(await Promise.race([until.closed(), delay(1_000, false, { ref: false })]), true)
  assert.deepEqual(await action(input), { accepted: true })

  const reopened = await watch('existing')
  const restored = await reopened(state => state.status === 'idle')
  assert.deepEqual(restored.log.map(entry => entry.update.content.text), ['previous prompt', 'previous answer'])
  assert.deepEqual(restored.acceptedRequestIds, [input.requestId])
  assert.deepEqual(await action(input), { accepted: true })
  assert.deepEqual(await action(prompt('existing', 'fresh-request', 'after reconnect')), { accepted: true })
  const result = await reopened(finished(1))
  assert.equal(result.log.at(-2).update.content.text, 'after reconnect')
  const received = await messages()
  assert.equal(received.filter(event => event.method === 'spawn').length, 2)
  assert.deepEqual(received.filter(event => event.method === 'prompt').map(event => event.text), ['disconnect', 'after reconnect'])
})
