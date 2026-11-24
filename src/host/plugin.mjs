import pkg from '../../package.json' with { type: 'json' }
import { installDualWebEntry } from './dual-web-entry.mjs'
import { createWebModeRoute, openWebModes } from './web-mode.mjs'
import { webModeFor } from '../shared/web-mode.js'
import { installCodexHost } from './codex-adapter.mjs'

export const name = pkg.name
export const inject = ['connection', 'loader', 'attachments']

export async function apply(ctx, { sharedWeb = false } = {}) {
  const owner = new AbortController()
  const profile = ctx.get('profileContext')
  ctx.effect(() => () => owner.abort())
  const state = sharedWeb && await openWebModes(profile)
  if (state) {
    ctx.effect(() => ctx.connection.fetch.register(createWebModeRoute(state)))
    installDualWebEntry(ctx, state)
  }
  const codexAvailable = () => !state || state.preferences.coexist || webModeFor(state.preferences) === 'codex'
  const register = (route, scope = ctx) => scope.effect(() => scope.connection.fetch.register(state ? {
    ...route,
    fetch: request => codexAvailable() ? route.fetch(request) : new Response(null, { status: 404 }),
  } : route))
  return installCodexHost(ctx, owner.signal, profile, !state, register, codexAvailable)
}
