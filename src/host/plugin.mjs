import pkg from '../../package.json' with { type: 'json' }
import { installDualWebEntry } from './dual-web-entry.mjs'
import { createWebModeRoute, openWebModes } from './web-mode.mjs'
import { webModeFor } from '../shared/web-mode.js'
import { installCodexHost } from './codex-adapter.mjs'
import { acpAgentMetadata, readAcpAgents } from './acp-configuration.mjs'

export const name = pkg.name
export const inject = ['connection', 'loader', 'attachments']

export async function apply(ctx, { sharedWeb = false, acpAgents = [] } = {}) {
  const owner = new AbortController()
  const profile = ctx.get('profileContext')
  ctx.effect(() => () => owner.abort())
  const state = sharedWeb && await openWebModes(profile)
  if (state) {
    const agents = readAcpAgents(acpAgents, message => ctx.logger.warn(message))
    ctx.effect(() => ctx.connection.fetch.register(createWebModeRoute(state)))
    installDualWebEntry(ctx, state, acpAgentMetadata(agents))
    if (agents.length) {
      const { createAcpRoutes } = await import('./acp/routes.mjs')
      ctx.inject(['subprocess'], scope => {
        const routes = createAcpRoutes(agents, owner.signal, scope.subprocess)
        for (const route of routes) {
          scope.effect(() => scope.connection.fetch.register({
            ...route, fetch: request => state.preferences.coexist && !state.preferences.exclusive
              ? route.fetch(request) : new Response(null, { status: 404 }),
          }))
        }
      })
    }
  }
  const codexAvailable = () => !state || state.preferences.coexist || webModeFor(state.preferences) === 'codex'
  const register = (route, scope = ctx) => scope.effect(() => scope.connection.fetch.register(state ? {
    ...route,
    fetch: request => codexAvailable() ? route.fetch(request) : new Response(null, { status: 404 }),
  } : route))
  return installCodexHost(ctx, owner.signal, profile, !state, register, codexAvailable)
}
