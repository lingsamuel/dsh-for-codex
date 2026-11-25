import { randomUUID } from 'node:crypto'
import * as titleProvider from '@deepseek-ai/dsh-session-title-all-prompts-llm'

// 沿用 DSH 默认标题服务的输出预算，兼容最低档位也会计入推理 Token 的模型。
const config = { targetWords: 5, targetCjkCharacters: 10, maxInputBytes: 4096, maxOutputTokens: 4096, timeoutMs: 60_000 }

async function listTextModels(llm, provider) {
  const models = await llm.listModels(provider)
  return models.filter(model => !model.inputModalities || model.inputModalities.includes('text'))
    .map(({ id, name }) => ({ id, name }))
}

/** 只复用官方拟标题提供方。Codex 负责历史、触发、保护手动标题和原生写回。 */
export function createDshTitleProvider(ctx) {
  const scope = ctx.isolate('sessionTitle').isolate('llm')
  const beforeRequests = new Map()
  let provider
  let ready
  scope.provide('sessionTitle', { register(value) { provider = value } })
  scope.provide('llm', {
    async prepareCall(...args) {
      const llm = ctx.get('llm')
      if (!llm) throw new Error('DSH 模型服务不可用。')
      const call = await llm.prepareCall(...args)
      return { config: call.config, async *stream(options) {
        // 官方提供方准备好路由后才进入 stream，先持久化 Codex 的请求注记再发给模型。
        await beforeRequests.get(options.sessionId)?.()
        options.signal?.throwIfAborted()
        yield* call.stream(options)
      } }
    },
  })

  return {
    defaultSelection() {
      const selection = ctx.get('agentDefaultModel')?.currentSelection()
      return selection && { provider: selection.provider, model: selection.model }
    },
    async catalog() {
      const llm = ctx.get('llm')
      const providers = llm?.listProviders() ?? []
      const results = await Promise.allSettled(providers.map(async ({ id, name }) => ({
        id, name, models: await listTextModels(llm, id),
      })))
      const groups = [], failures = []
      for (const [index, result] of results.entries()) {
        if (result.status === 'rejected') failures.push(providers[index].id)
        else if (result.value.models.length) groups.push(result.value)
      }
      return { groups, failures }
    },
    async hasModel(providerId, modelId) {
      const llm = ctx.get('llm')
      return llm && (await listTextModels(llm, providerId).catch(() => [])).some(model => model.id === modelId)
    },
    async generate(route, currentTitle, texts, signal, beforeRequest) {
      signal.throwIfAborted()
      ready ??= Promise.resolve(scope.plugin(titleProvider, config)).catch(error => {
        ready = undefined
        throw error
      })
      await ready
      signal.throwIfAborted()
      const id = `codex-title:${randomUUID()}`
      if (beforeRequest) beforeRequests.set(id, beforeRequest)
      try {
        const result = await provider.generate({
          // 该请求不属于 DSH 原生会话日志，结果由原有 Codex 注记持久化。
          session: { id, append() {} },
          messages: texts.map((text, index) => ({ seq: index + 1, text })),
          ...(currentTitle && { currentTitle: { title: currentTitle, source: { kind: 'provider' } } }),
          route, signal,
        })
        return result.title
      } finally {
        beforeRequests.delete(id)
      }
    },
  }
}
