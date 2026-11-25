import pkg from '../../package.json' with { type: 'json' }
import { installDualWebEntry, installStandaloneAcpEntry } from './dual-web-entry.mjs'
import { createWebModeRoute, openWebModes } from './web-mode.mjs'
import { webModeFor } from '../shared/web-mode.js'
import { installCodexHost } from './codex-adapter.mjs'
import { acpAgentMetadata } from './acp-configuration.mjs'
import { openAcpSettings } from './acp-settings.mjs'
import { createAcpRuntime } from './acp/routes.mjs'

export const name = pkg.name
export const inject = ['connection', 'loader', 'attachments']

export async function apply(ctx, { sharedWeb = false, acpAgents = [] } = {}) {
  const owner = new AbortController()
  const profile = ctx.get('profileContext')
  ctx.effect(() => () => owner.abort())
  const state = sharedWeb && await openWebModes(profile)
  const settings = profile && await openAcpSettings(profile, acpAgents, message => ctx.logger.warn(message)).catch(error => {
    ctx.logger.warn('无法载入 ACP Agent 设置。', error.message)
    return undefined
  })
  let acpRuntime
  const getAcpSources = () => {
    const acpAgents = acpAgentMetadata((settings?.agents ?? []).filter(agent => agent.enabled !== false))
    const drainingAcpAgents = acpRuntime?.drainingAgents()
    return { acpAgents, ...(drainingAcpAgents?.length && { drainingAcpAgents }) }
  }
  if (state) {
    ctx.effect(() => ctx.connection.fetch.register(createWebModeRoute(state)))
    installDualWebEntry(ctx, state, getAcpSources)
  } else installStandaloneAcpEntry(ctx, getAcpSources)
  if (settings) {
    ctx.effect(() => ctx.connection.fetch.register(settings.route))
    ctx.inject(['subprocess'], scope => {
      const lifetime = new AbortController()
      const signal = AbortSignal.any([owner.signal, lifetime.signal])
      const runtime = createAcpRuntime(settings.agents, signal, scope.subprocess, settings.subscribe)
      acpRuntime = runtime
      scope.effect(() => () => {
        lifetime.abort()
        if (acpRuntime === runtime) acpRuntime = undefined
      })
      for (const route of runtime.routes) scope.effect(() => scope.connection.fetch.register({
        ...route, fetch: request => !state || state.preferences.coexist && !state.preferences.exclusive
          ? route.fetch(request) : new Response(null, { status: 404 }),
      }))
    })
  }
  const codexAvailable = () => !state || state.preferences.coexist || webModeFor(state.preferences) === 'codex'
  const register = (route, scope = ctx) => scope.effect(() => scope.connection.fetch.register(state ? {
    ...route,
    fetch: request => codexAvailable() ? route.fetch(request) : new Response(null, { status: 404 }),
  } : route))
  return installCodexHost(ctx, owner.signal, profile, !state, register, codexAvailable)
}
