import assert from 'node:assert/strict'
import test from 'node:test'
import { filterWorkspaceRows, toggleWorkspaceAgent, workspaceSessionFilter } from '../src/client/native-dsh/aggregate-workspace-filter.js'

const ordinary = { retainedBy: {} }
const list = {
  ids: ['codex:a', 'codex:archive', 'codex:old-draft', 'agent:b', 'agent:draft'],
  byId: {
    'codex:a': ordinary, 'codex:archive': ordinary, 'agent:b': ordinary,
    'codex:old-draft': { blank: true, retainedBy: {} },
    'agent:draft': { blank: true, retainedBy: { mainView: 1 } },
  },
}
const rows = [
  { workspaceId: 'registered', sessionIds: ['codex:a'] },
  { workspaceId: 'archive-directory', sessionIds: ['codex:archive'] },
  { workspaceId: 'old-draft-directory', sessionIds: ['codex:old-draft'] },
  { workspaceId: 'draft-directory', sessionIds: ['agent:draft'] },
  { workspaceId: 'ordinary-directory', sessionIds: ['agent:b'] },
]
const codexOnly = id => id.startsWith('codex:')
const registered = id => id === 'registered'
const archiveIds = ['codex:archive']

test('逐项切换按来源稳定 ID 存储，清空与默认全部有不同含义', () => {
  const available = ['dsh', 'codex', 'agent']
  const selected = toggleWorkspaceAgent(null, available, 'agent')
  assert.deepEqual(selected, ['dsh', 'codex'])
  assert.deepEqual(toggleWorkspaceAgent(selected, ['dsh', 'agent'], 'dsh'), ['codex'])
  assert.deepEqual(toggleWorkspaceAgent(['codex'], available, 'codex'), [])
  assert.deepEqual(toggleWorkspaceAgent([], available, 'agent'), ['agent'])
})

test('清空筛选保留登记工作区和当前草稿，普通会话只从侧栏隐藏', () => {
  const matches = () => false
  const visible = workspaceSessionFilter(list, matches)
  assert.deepEqual(list.ids.filter(visible), ['agent:draft'])
  assert.deepEqual(filterWorkspaceRows(rows, list, visible, registered, { archivedSessionIds: archiveIds, archivedFilter: 'default' }), [
    { workspaceId: 'registered', sessionIds: [] },
    { workspaceId: 'draft-directory', sessionIds: ['agent:draft'] },
  ])
  assert.strictEqual(list.byId['codex:a'], ordinary)
})

test('自动目录仅在有匹配且可显示的会话时显示', () => {
  const visible = workspaceSessionFilter(list, codexOnly)
  const filtered = archivedFilter => filterWorkspaceRows(rows, list, visible, registered, { archivedSessionIds: archiveIds, archivedFilter })
  assert.deepEqual(filtered('default').map(row => row.workspaceId), ['registered', 'draft-directory'])
  assert.deepEqual(filtered('show').map(row => row.workspaceId), ['registered', 'archive-directory', 'draft-directory'])
})
