import { z } from 'zod'
import { codexSchedulePath } from './schedule-for-codex.js'

export const subscriptionPaths = {
  codex: '/api/codex/watch',
  schedule: codexSchedulePath,
  acp: '/api/acp/watch',
}

export const subscriptionNamespace = 'dshWebSubscriptions'

const strict = (name, schema) => ({ mode: 'strict', typeSymbol: `dsh-for-codex/web-subscriptions#${name}`, create: () => schema })
const parameter = (name, schema) => {
  const codec = strict(name, schema)
  return { name, wire: name, source: 'json', codec, strictCodec: codec }
}

export const subscriptionDescriptor = {
  id: `dsh-for-codex#${subscriptionNamespace}/open`,
  service: subscriptionNamespace,
  namespace: subscriptionNamespace,
  method: 'open',
  invocation: { kind: 'direct' },
  mode: 'stream',
  parameters: [
    parameter('kind', z.enum(Object.keys(subscriptionPaths))),
    parameter('query', z.string()),
  ],
  uplink: { codec: strict('credit', z.literal(true)) },
  cancellation: { parameter: 'signal' },
  result: strict('chunk', z.string()),
}
