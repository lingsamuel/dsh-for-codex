import { Button, Menu, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import { useRef, useState, useSyncExternalStore } from 'react'
import { ApprovalFallback } from '../native-dsh/approval-ui.jsx'
import { adaptSlot } from '../native-dsh/slot-adapter.js'
import { observeAcpPermission } from './permission-view.js'

const locale = 'harness.approval'
const labels = {
  zh: { waiting: '等待审批', permissions: '允许此工具操作？', cancel: '取消' },
  en: { waiting: 'Waiting for approval', permissions: 'Allow this tool operation?', cancel: 'Cancel' },
}
const composer = 'conversation.composer'
const configSlot = 'conversation.input.left'

function PermissionCard({ request, session, t }) {
  const active = useRef(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  async function decide(optionId) {
    if (active.current) return
    active.current = true
    setPending(true)
    setError('')
    try {
      const result = await session.replyPermission(request.requestId, optionId)
      if (result.ok) return
      setError(result.error.message)
    } catch (failure) {
      setError(failure.message)
    }
    active.current = false
    setPending(false)
  }
  return <section data-acp-approval="">
    <ApprovalFallback request={{ kind: 'permissions', reason: request.toolCall.title }} pending={pending} t={t}>
      {request.options.map(option => <Button key={option.optionId} size="sm" variant="outline" disabled={pending}
        onClick={() => void decide(option.optionId)}>{option.name}</Button>)}
      <Button size="sm" variant="ghost" disabled={pending} onClick={() => void decide()}>{t('cancel')}</Button>
    </ApprovalFallback>
    {error && <p role="alert">{error}</p>}
  </section>
}

function PermissionComposer({ matched, acpSourceSession: session, t }) {
  const requests = session.acpPermissions
  const pending = useSyncExternalStore(requests.subscribe, requests.getSnapshot)
  const request = pending.find(item => item.requestId === matched.key)
  return request && <PermissionCard key={request.requestId} {...{ request, session, t }} />
}

function ConfigOption({ option, session }) {
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  async function select(value) {
    setOpen(false)
    setSaving(true)
    setError('')
    try {
      const result = await session.setConfigOption(option.id, value)
      if (!result.ok) setError(result.error.message)
    } catch (failure) {
      setError(failure.message)
    } finally {
      setSaving(false)
    }
  }
  const values = option.type === 'select' ? option.options.flatMap(item => item.options ?? [item]) : []
  const current = values.find(item => item.value === option.currentValue)?.name
  return <>
    {option.type === 'boolean' ? <Switch checked={option.currentValue} disabled={saving} label={option.name}
      title={option.description ?? option.name} onChange={value => void select(value)} /> :
      <Menu open={open} onClose={() => setOpen(false)} portal autoFocus side="top"
        items={values.map(item => ({ id: item.value, label: item.name }))}
        selectedId={option.currentValue} onSelect={value => void select(value)}
        anchor={<Button size="sm" variant="ghost" disabled={saving} aria-haspopup="menu" aria-expanded={open}
          title={option.description ?? option.name} onClick={() => setOpen(!open)}>
          {current ? `${option.name} · ${current}` : option.name}
        </Button>} />}
    {error && <span role="alert">{error}</span>}
  </>
}

function ConfigControls({ acpSourceSession: session }) {
  const directory = session.acpConfigOptions
  const options = useSyncExternalStore(directory.subscribe, directory.getSnapshot)
  return options.filter(option => option.type === 'boolean' || option.type === 'select')
    .map(option => <ConfigOption key={option.id} {...{ option, session }} />)
}

/** 把 ACP 来源的原生选项和审批装到 DSH 现成的会话插槽。 */
export function installAcpControls(ctx, ownsSession) {
  ctx.effect(() => ctx.locale.register(locale, labels))
  ctx.inject(['uiSession', 'sessions'], scope => {
    const publish = scope.uiSession.registerPendingInteraction(() => 0.5)
    const installed = new WeakSet()
    scope.uiSession.provide({
      resolve(binding) {
        if (ownsSession(binding.sessionId) && !installed.has(binding)) {
          installed.add(binding)
          binding.ctx.effect(() => observeAcpPermission(binding.session.acpPermissions, binding.sessionId, publish))
        }
        return {}
      },
    })
    const sessionProps = id => ({ acpSourceSession: ownsSession(id) ? scope.sessions.binding(id)?.session : undefined })
    scope.slots.inject(composer, () => scope.slots.register({
      name: composer, id: 'acp-approval', locale, inject: sessionProps,
      select: ({ pendingInteraction }) => pendingInteraction?.acpPermission ? pendingInteraction : null,
    }, props => props.acpSourceSession ? <PermissionComposer {...props} /> : null))
    scope.slots.inject(configSlot, () => scope.slots.register({
      name: configSlot, id: 'acp-options', order: 60, inject: sessionProps,
    }, props => props.acpSourceSession ? <ConfigControls {...props} /> : null))

    // ACP 的配置来自 Agent 握手。原生模型和权限控件仍适用于各自的 DSH/Codex 会话。
    for (const slot of ['conversation.input.model', 'conversation.input.permission']) {
      adaptSlot(scope, slot, () => true, (inject, Native) => ({
        inject: (id, ...args) => ownsSession(id) ? { acpSession: true } : inject(id, ...args),
        component: ({ acpSession, ...props }) => acpSession ? null : <Native {...props} />,
      }))
    }
  })
}
