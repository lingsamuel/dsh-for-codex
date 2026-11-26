import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createAcpSettingsRequests, acpSourcesChanged, parseAcpArguments } from '../src/client/native-acp/settings-state.js'

const agent = { id: 'local', name: 'Local', command: 'agent', args: [], envKeys: ['TOKEN'], enabled: true }

function fixture(t, handler) {
  const previousDocument = globalThis.document
  globalThis.document = { baseURI: 'http://localhost/web/' }
  t.after(() => { globalThis.document = previousDocument })
  const owner = new AbortController()
  t.after(() => owner.abort())
  const snapshots = []
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.href, 'http://localhost/web/api/acp/settings')
    assert.equal(options.signal, owner.signal)
    const payload = options.body && JSON.parse(options.body)
    calls.push(payload)
    return handler(payload)
  })
  return { requests: createAcpSettingsRequests(owner.signal, value => snapshots.push(value)), calls, snapshots }
}

test('连续完成的 ACP 字段编辑依次携带 Host 确认的版本', async t => {
  let view = { revision: 1, agents: [agent] }
  const { requests, calls, snapshots } = fixture(t, payload => {
    if (payload?.name) view = { revision: 2, agents: [{ ...agent, name: payload.name }] }
    if (payload?.env) view = { revision: 3, agents: [{ ...view.agents[0], envKeys: ['TOKEN', 'EMPTY'] }] }
    return Response.json(view)
  })
  await requests.load()
  const name = { action: 'update', id: agent.id, name: 'Renamed' }
  const credentials = { action: 'update', id: agent.id, env: { EMPTY: '' } }
  assert.deepEqual(await Promise.all([requests.mutate(name), requests.mutate(credentials)]), [true, true])
  assert.deepEqual(calls, [undefined, { ...name, revision: 1 }, { ...credentials, revision: 2 }])
  assert.deepEqual(snapshots.at(-1), { view, error: '', pending: false, loading: false })
})

test('ACP 编辑冲突重新读取 Host 且未重放其余旧编辑', async t => {
  const newer = { revision: 2, agents: [{ ...agent, name: 'Another tab' }] }
  let firstRead = true
  const { requests, calls, snapshots } = fixture(t, payload => {
    if (!payload && firstRead) {
      firstRead = false
      return Response.json({ revision: 1, agents: [agent] })
    }
    if (!payload) return Response.json(newer)
    if (payload.revision === 1) return Response.json({ error: '设置已变更' }, { status: 409 })
    return Response.json({ revision: 3, agents: [{ ...newer.agents[0], enabled: false }] })
  })
  await requests.load()
  const name = { action: 'update', id: agent.id, name: 'This tab' }
  const toggle = { action: 'update', id: agent.id, enabled: false }
  assert.deepEqual(await Promise.all([requests.mutate(name), requests.mutate(toggle)]), [false, false])
  assert.deepEqual(calls, [undefined, { ...name, revision: 1 }, undefined])
  assert.deepEqual(snapshots.at(-1), { view: newer, error: '设置已变更', pending: false, loading: false })
  assert.equal(await requests.mutate(toggle), true)
  assert.deepEqual(calls.at(-1), { ...toggle, revision: 2 })
})

test('ACP 刷新提示跟踪已装配来源的身份与名称', () => {
  assert.equal(acpSourcesChanged(undefined, [agent]), false)
  assert.equal(acpSourcesChanged([], [agent]), true)
  assert.equal(acpSourcesChanged([agent], [{ ...agent, command: 'replacement', envKeys: [] }]), false)
  assert.equal(acpSourcesChanged([agent], [{ ...agent, enabled: false }]), true)
  assert.equal(acpSourcesChanged([agent], [{ ...agent, name: 'Renamed' }]), true)
  assert.equal(acpSourcesChanged([agent], [{ ...agent, id: 'replacement' }]), true)
})

test('ACP 刷新提示跟踪来源品牌变化', () => {
  const active = [{ id: agent.id, name: agent.name, brand: 'grok' }]
  assert.equal(acpSourcesChanged(active, [{ ...agent, command: '/opt/bin/grok' }]), false)
  assert.equal(acpSourcesChanged(active, [{ ...agent, command: 'claude-agent-acp' }]), true)
  assert.equal(acpSourcesChanged(active, [agent]), true)
})

test('ACP 启动参数保留独立参数的空格、空字符串与转义', () => {
  assert.deepEqual(parseAcpArguments('["--name","with space","","say \\\"hello\\\"","one\\ntwo"]'),
    ['--name', 'with space', '', 'say "hello"', 'one\ntwo'])
  assert.deepEqual(parseAcpArguments('   '), [])
  assert.equal(parseAcpArguments('[1]'), undefined)
  assert.equal(parseAcpArguments('['), undefined)
})
