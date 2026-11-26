export const codexFileScopePrefix = 'codex:'
export const standaloneExternalWorkspacePrefix = 'harness-workspace:'
export const nativeSessionClient = '@deepseek-ai/dsh-api-session-controller'
export const nativeControllerPackages = {
  sessions: nativeSessionClient,
  workspaces: '@deepseek-ai/dsh-api-workspace-controller',
}
export const codexClientReloadEvent = 'dsh-codex:client-reload'

/** 第一次打开聚合页时继承原生查看偏好，此后各入口只整理自己的组。 */
export function installAggregateWorkspaceStorage(local, prototype) {
  const key = 'dsh.workspace.view.v5'
  const aggregateKey = 'dsh.aggregate.workspace.view.v5'
  const initial = local.getItem(key)
  if (initial !== null && local.getItem(aggregateKey) === null) local.setItem(aggregateKey, initial)
  for (const method of ['getItem', 'setItem', 'removeItem']) {
    const original = prototype[method]
    prototype[method] = function (name, ...args) {
      return original.call(this, this === local && name === key ? aggregateKey : name, ...args)
    }
  }
}

/** 独立保存各入口的当前会话和终端。纯 Codex 页沿用原有草稿存储。 */
export function installCodexStorageScope(local, prototype, mode = 'codex') {
  const closePrefix = 'dsh.terminal.close.v1.'
  const terminalPrefixes = ['dsh.terminal.binding.v1.', closePrefix]
  const agentPage = mode.startsWith('acp:')
  const prefixes = mode === 'codex' || agentPage ? ['dsh.conversation.', ...terminalPrefixes] : terminalPrefixes
  const modePrefix = prefix => `dsh.${mode}.` + prefix.slice(4)
  let closeRoutingReady = mode !== 'aggregate'
  for (const method of ['getItem', 'setItem', 'removeItem']) {
    const original = prototype[method]
    prototype[method] = function (key, ...args) {
      if (this !== local || typeof key !== 'string') return original.call(this, key, ...args)
      const prefix = prefixes.find(prefix => key.startsWith(prefix))
      if (prefix) key = modePrefix(prefix) + key.slice(prefix.length)
      else if (key === 'dsh.sessions.current' || agentPage && key === 'dsh.workspace.view.v5') key = modePrefix(key)
      return original.call(this, key, ...args)
    }
  }
  const indexKey = prototype.key
  prototype.key = function (index) {
    const key = indexKey.call(this, index)
    if (this !== local || key === null) return key
    for (const prefix of terminalPrefixes) {
      const codex = modePrefix(prefix)
      if (key.startsWith(codex)) {
        if (prefix === closePrefix && !closeRoutingReady) return null
        return prefix + key.slice(codex.length)
      }
      if (key.startsWith(prefix)) return null
    }
    return key
  }
  if (mode === 'aggregate') return () => {
    if (closeRoutingReady) return []
    closeRoutingReady = true
    // 原生终端构造时会立即重放。混排的关闭记录由已经装好来源路由的控制器补发。
    const savedPrefix = modePrefix(closePrefix)
    const pending = []
    for (let index = 0; index < local.length; index++) {
      const key = indexKey.call(local, index)
      if (key?.startsWith(savedPrefix)) pending.push(key.slice(savedPrefix.length))
    }
    return pending
  }
}

export const conflictingClientPackages = new Set([
  nativeSessionClient,
  '@deepseek-ai/dsh-api-job-controller',
  nativeControllerPackages.workspaces,
  '@deepseek-ai/dsh-client-file-upload',
  '@deepseek-ai/dsh-client-ui-brand-official',
  '@deepseek-ai/dsh-client-ui-agent-preset',
  '@deepseek-ai/dsh-client-ui-jobs',
  '@deepseek-ai/dsh-client-ui-message-feedback',
  '@deepseek-ai/dsh-client-ui-plan',
  '@deepseek-ai/dsh-client-ui-schedule',
  '@deepseek-ai/dsh-client-ui-skill',
  '@deepseek-ai/dsh-experimental-client-ui-forge',
  '@deepseek-ai/dsh-session-log-export',
])

export function selectCodexBoot(graph, excluded = conflictingClientPackages) {
  const retained = new Set(graph.entries.filter(entry => !excluded.has(entry.id)).map(entry => entry.id))
  // 有静态导入的模块仍须由加载器提供，服务依赖则只引用本页启用的条目。
  const entries = graph.entries.filter(entry => retained.has(entry.id)).map(entry => entry.inject
    ? { ...entry, inject: entry.inject.filter(id => retained.has(id)) }
    : entry)
  const batches = graph.batches.map(batch => ({
    ...batch, entries: batch.entries.filter(id => retained.has(id)),
  })).filter(batch => batch.entries.length > 0)
  return { ...graph, entries, batches }
}

/** 在原生客户端装配前接入，启动和热更新都采用当前页面的插件清单。 */
export function installCodexGraphSync(loader, boot, adapterId, selectGraph, requestReload, controllerIds = [], prepareEntries) {
  const revision = (graph, id) => graph.entries.find(entry => entry?.id === id)?.rev
  const tracked = new Map([adapterId, ...controllerIds].map(id => [id, revision(boot, id)]))
  const create = loader.create
  let reloadRequested = false

  function reloadPage() {
    if (!reloadRequested) {
      reloadRequested = true
      requestReload()
    }
    return Promise.resolve()
  }

  loader.create = function (...args) {
    const modules = create.apply(this, args)
    const { entries } = modules
    prepareEntries?.(entries)
    const sync = entries.sync.bind(entries)
    const reload = entries.reload.bind(entries)
    entries.sync = graph => {
      // 由 DSH 自己识别 Host 版本变化及未知格式，避免用旧页的装配规则解释新版本。
      if (graph?.release?.version !== boot.release?.version || graph?.release?.commit !== boot.release?.commit
        || !Array.isArray(graph?.entries) || !Array.isArray(graph.batches)) return sync(graph)
      // 会话视图仍持有控制器。先刷新文档才能完整释放绑定及对应的视图。
      for (const [id, rev] of tracked) {
        if (revision(graph, id) !== rev) return reloadPage()
      }
      return sync(selectGraph(graph))
    }
    entries.reload = (id, rev) => tracked.has(id) && rev !== tracked.get(id) ? reloadPage() : reload(id, rev)
    return modules
  }
}

/** 让 DSH Loader 创建和管理官方控制器，只隔离它们所提供的同名服务。 */
export function isolateNativeControllerEntries(entries, packages) {
  const providers = new Map(Object.entries(packages).map(([service, id]) => [id, { service, ...Promise.withResolvers() }]))
  const start = entries.start
  entries.start = function (loader, manifest) {
    for (const [id, provider] of providers) {
      if (!manifest.plugins.some(plugin => plugin.id === id)) provider.resolve()
    }
    const create = loader.create
    loader.create = async function (options, ...args) {
      const provider = providers.get(options.name)
      if (!provider) return create.call(this, options, ...args)
      options.isolate = { ...options.isolate, [provider.service]: true }
      try {
        const id = await create.call(this, options, ...args)
        // 创建条目即可取得作用域。等待整个图启动会让聚合插件反过来等待自身。
        const entry = this.resolve(id)
        provider.resolve(entry.fiber && entry.ctx)
        return id
      } catch (error) {
        provider.resolve()
        throw error
      }
    }
    return start.call(this, loader, manifest)
  }
  return Promise.all([...providers.values()].map(({ service, promise }) => promise.then(scope => [service, scope])))
    .then(Object.fromEntries)
}
