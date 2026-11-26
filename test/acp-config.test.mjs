import assert from 'node:assert/strict'
import test from 'node:test'
import { acpAgentMetadata, readAcpAgents } from '../src/host/acp-configuration.mjs'

test('ACP 配置按来源校验，浏览器元数据只公开来源展示字段', () => {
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
  assert.deepEqual(acpAgentMetadata(agents), [
    { id: 'grok', name: 'Grok', brand: 'grok' },
    { id: 'another', name: 'Another' },
  ])
})

test('已改名或使用绝对命令路径的 ACP 来源仍保留品牌', () => {
  const agents = [
    { id: 'one', name: 'Work', command: '/opt/tools/grok' },
    { id: 'two', name: 'Personal', command: 'C:\\Agent Tools\\claude-agent-acp.exe' },
    { id: 'three', name: 'Grok', command: '/opt/tools/other-agent' },
  ]
  assert.deepEqual(acpAgentMetadata(agents), [
    { id: 'one', name: 'Work', brand: 'grok' },
    { id: 'two', name: 'Personal', brand: 'claude' },
    { id: 'three', name: 'Grok' },
  ])
})
