import { cloneElement, useCallback, useRef, useState } from 'react'
import { Menu, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import { adaptChildren } from './element-tree.js'
import { harnessPresetId } from './harness-controllers.js'

const newSession = 'sidebar.session.action'
const rowSource = 'sidebar.session.row.trailing'

function HarnessMenu({ children, sources, start }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef(null)
  const returnFocus = useCallback(() => trigger.current, [])
  const anchor = adaptChildren(children, element => element.type !== 'button' ? element : cloneElement(element, {
    'aria-haspopup': 'menu',
    'aria-expanded': open,
    onClick: event => {
      trigger.current = event.currentTarget
      setOpen(!open)
    },
  }))
  if (anchor === children) return children
  // 新建按钮需要直接参与侧栏行的弹性布局，菜单弹层单独使用该按钮定位。
  return <>
    {anchor}
    <span hidden>
      <Menu open={open} onClose={() => setOpen(false)} portal autoFocus anchor={null} anchorRef={trigger} returnFocus={returnFocus}
        items={sources.map(({ id, name }) => ({ id, label: name }))}
        onSelect={source => { setOpen(false); start(source) }} />
    </span>
  </>
}

/** 沿用 DSH 的新建按钮、原生菜单和工作区导航，将来源作为创建请求的一部分。 */
export function installHarnessPicker(ctx, sources, sessionIdentity) {
  const names = new Map(sources.map(({ id, name }) => [id, name]))
  const choices = sources.filter(source => !source.retiring)
  ctx.inject(['uiWorkspace'], scope => {
    scope.slots.inject(newSession, () => scope.slots.register({
      name: newSession,
      id: 'harness-session-source',
      inject: () => ({ sources: choices, start: id => scope.uiWorkspace.startSession(undefined, { agentPreset: harnessPresetId(id) }) }),
    }, HarnessMenu))
  })
  ctx.slots.inject(rowSource, () => ctx.slots.register({
    name: rowSource,
    id: 'harness-session-source-label',
    select: ({ sessionId }) => names.has(sessionIdentity(sessionId).sourceId),
  }, ({ sessionId }) => <Tag>{names.get(sessionIdentity(sessionId).sourceId)}</Tag>))
}
