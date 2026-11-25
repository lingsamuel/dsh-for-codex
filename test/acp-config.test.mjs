import assert from 'node:assert/strict'
import test from 'node:test'
import { acpAgentMetadata, readAcpAgents } from '../src/host/acp-configuration.mjs'

test('ACP 配置按来源校验，浏览器元数据只标识名称和身份', () => {
  const grok = { id: 'grok', name: 'Grok', command: 'grok', args: ['agent', 'stdio'], env: { PRIVATE_VALUE: 'sensitive' } }
  const invalid = []
  const agents = readAcpAgents([
    { ...grok, id: 'codex' },
    grok,
    { ...grok, name: 'Duplicate' },
    { ...grok, id: 'invalid:alias' },
    { ...grok, id: 'test', env: { count: 1 } },
    { id: 'another', name: 'Another', command: '/opt/agent tools/bin/start' },
  ], problem => invalid.push(problem))
  assert.deepEqual(agents, [grok, { id: 'another', name: 'Another', command: '/opt/agent tools/bin/start', args: [], env: {} }])
  assert.equal(invalid.length, 4)
  assert.deepEqual(acpAgentMetadata(agents), [{ id: 'grok', name: 'Grok' }, { id: 'another', name: 'Another' }])
})
