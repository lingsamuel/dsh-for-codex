import { cloneElement, useCallback, useRef, useState, useSyncExternalStore } from 'react'
import { FISH_LOGO_PATH, FISH_LOGO_VIEWBOX, IconAgentPresetOutlineRegular, Menu } from '@deepseek-ai/dsh-client-ui-primitives'
import claudeIcon from '../../../assets/claude-icon.svg'
import grokIcon from '../../../assets/grok-icon.svg'
import { selectSessionScheduleFacts } from '../../../forks/dsh-schedule-for-codex/client/session-schedule-state.ts'
import { CodexBrandMark } from './branding.jsx'
import { adaptChildren } from './element-tree.js'
import { harnessPresetId } from './harness-controllers.js'

const newSession = 'sidebar.session.action'
const rowSource = 'sidebar.session.row.leading'
const brandIcons = new Map([['grok', grokIcon], ['claude', claudeIcon]])
const noClockCatalog = { subscribe: () => () => {}, getSnapshot: () => null }
const locale = 'harness.picker'
const labels = {
  zh: { create: '使用来源新建会话', manage: '管理原生工作区' },
  en: { create: 'New session with', manage: 'Manage original workspace' },
}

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

function HarnessSourceIcon({ source, sessionId, useClockCatalog }) {
  const clock = useClockCatalog(catalog => catalog)
  const hasClock = useSyncExternalStore(clock.subscribe, () => {
    const snapshot = clock.getSnapshot()
    return snapshot !== null && selectSessionScheduleFacts(snapshot, sessionId).hasActive
  })
  if (hasClock) return null
  const { id, name, brand } = source
  const size = 16
  const icon = brandIcons.get(brand)
  if (icon) return <img src={icon} width={size} height={size} alt={name} title={name} draggable={false} />
  // 让原生图标槽直接居中 SVG，避免文字容器的行高和基线抬高图标。
  if (id === 'codex') return <CodexBrandMark size={size} title={name} />
  const fish = id === 'dsh'
  const { width, height } = fish ? FISH_LOGO_VIEWBOX : { width: size, height: size }
  return <svg width={size} height={size} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={name}>
    <title>{name}</title>
    {fish ? <path d={FISH_LOGO_PATH} fill="currentColor" /> : <IconAgentPresetOutlineRegular size={size} />}
  </svg>
}

/** 沿用 DSH 的新建按钮、原生菜单和工作区导航，将来源作为创建请求的一部分。 */
export function installHarnessPicker(ctx, sources, { sessionIdentity, workspaceTargets, workspaces }) {
  const sourcesById = new Map(sources.map(source => [source.id, source]))
  const choices = sources.filter(source => !source.retiring)
  ctx.effect(() => ctx.locale.register(locale, labels))
  const t = ctx.locale.bind(locale)
  const clockCatalog = {
    // 原生与极简版的时钟共用这项注册。复用它注入的目录，状态更新时让出行首。
    getSnapshot: () => ctx.slots.entriesOfSlot(rowSource)
      .find(entry => entry.options.id === 'schedule-mark')?.inject?.()?.hooks?.catalog ?? noClockCatalog,
    subscribe: listener => ctx.slots.subscribe(rowSource, listener),
  }
  ctx.inject(['uiWorkspace'], scope => {
    scope.slots.inject(newSession, () => scope.slots.register({
      name: newSession,
      id: 'harness-session-source',
      inject: () => ({ sources: choices, start: id => scope.uiWorkspace.startSession(undefined, { agentPreset: harnessPresetId(id) }) }),
    }, HarnessMenu))
  })
  ctx.inject(['contextMenus', 'uiWorkspace', 'remoteAccess'], scope => {
    scope.effect(() => scope.contextMenus.register({
      id: 'harness.workspace.sources', target: 'workspace', order: 20,
      observe: () => [workspaces.list, scope.locale],
      resolve({ workspaceId }) {
        const owners = workspaceTargets(workspaceId)
        if (!owners.length) return []
        const actions = []
        if (scope.remoteAccess.source('workspace', workspaceId, 'session/create').getSnapshot()) {
          actions.push({ id: 'create', label: t('create'), children: choices.map(({ id, name }) => ({
            id: `create-${id}`, label: name, run: () => scope.uiWorkspace.startSession(workspaceId, { agentPreset: harnessPresetId(id) }),
          })) })
        }
        const registered = owners.filter(member => member.registered)
        if (registered.length > 1) {
          actions.push({ id: 'manage', label: t('manage'), children: registered.map(({ sourceId, nativeId }) => ({
            id: `manage-${sourceId}`, label: sourcesById.get(sourceId).name,
            disabled: !scope.remoteAccess.source('workspace', nativeId, 'workspace/rename').getSnapshot(),
            run() {
              const url = new URL(window.location.href)
              url.searchParams.set('mode', sourceId)
              window.open(url, '_blank', 'noopener')
            },
          })) })
        }
        return actions
      },
    }))
  })
  ctx.slots.inject(rowSource, () => ctx.slots.register({
    name: rowSource,
    id: 'harness-session-source-icon',
    inject: () => ({ hooks: { clockCatalog } }),
  }, props => {
    const source = sourcesById.get(sessionIdentity(props.sessionId).sourceId)
    return source ? <HarnessSourceIcon {...props} source={source} /> : null
  }))
}
