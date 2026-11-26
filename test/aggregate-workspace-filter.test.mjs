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
  { workspaceId: 'empty-registered', sessionIds: [] },
  { workspaceId: 'archive-directory', sessionIds: ['codex:archive'] },
  { workspaceId: 'old-draft-directory', sessionIds: ['codex:old-draft'] },
  { workspaceId: 'draft-directory', sessionIds: ['agent:draft'] },
  { workspaceId: 'ordinary-directory', sessionIds: ['agent:b'] },
]
const codexOnly = id => id.startsWith('codex:')
const archiveIds = ['codex:archive']

test('逐项切换按来源稳定 ID 存储，清空与默认全部有不同含义', () => {
  const available = ['dsh', 'codex', 'agent']
  const selected = toggleWorkspaceAgent(null, available, 'agent')
  assert.deepEqual(selected, ['dsh', 'codex'])
  assert.deepEqual(toggleWorkspaceAgent(selected, ['dsh', 'agent'], 'dsh'), ['codex'])
  assert.deepEqual(toggleWorkspaceAgent(['codex'], available, 'codex'), [])
  assert.deepEqual(toggleWorkspaceAgent([], available, 'agent'), ['agent'])
})

test('清空筛选隐藏所有项目并保留扁平列表的草稿预览', () => {
  const matches = () => false
  const visible = workspaceSessionFilter(list, matches)
  assert.deepEqual(list.ids.filter(visible), ['agent:draft'])
  assert.deepEqual(filterWorkspaceRows(rows, list, matches, { archivedSessionIds: archiveIds, archivedFilter: 'default' }), [])
  assert.strictEqual(list.byId['codex:a'], ordinary)
})

test('登记项目和自动目录都要求有来自已勾选 Agent 且符合归档筛选的会话', () => {
  const filtered = (matchesSource, archivedFilter) =>
    filterWorkspaceRows(rows, list, matchesSource, { archivedSessionIds: archiveIds, archivedFilter })
  assert.deepEqual(filtered(codexOnly, 'default').map(row => row.workspaceId), ['registered'])
  assert.deepEqual(filtered(codexOnly, 'show').map(row => row.workspaceId), ['registered', 'archive-directory'])
  assert.deepEqual(filtered(id => id.startsWith('agent:'), 'default').map(row => row.workspaceId),
    ['draft-directory', 'ordinary-directory'])
})

test('切换会话时，上一条仍被保留的空草稿不会留下空项目', () => {
  const switching = { ...list, byId: {
    'agent:draft': list.byId['agent:draft'],
    ...list.byId,
    'codex:old-draft': { blank: true, retainedBy: { mainView: 1 } },
  } }
  const filtered = filterWorkspaceRows(rows, switching, codexOnly,
    { archivedSessionIds: archiveIds, archivedFilter: 'default' })
  assert.deepEqual(filtered.map(row => row.workspaceId), ['registered'])
})
