import { codexFileScopePrefix, standaloneExternalWorkspacePrefix } from '../../shared/dual-web-entry.js'

const nativeSource = 'dsh'

function sourcePrefix(sourceId) {
  return sourceId === 'codex' ? codexFileScopePrefix : `${sourceId}:`
}

/** 只有外部来源需要展示前缀，后端调用仍使用来源自己的 ID。 */
export function harnessSessionId(sourceId, nativeId, baseId = nativeSource) {
  return sourceId === baseId ? nativeId : sourcePrefix(sourceId) + nativeId
}

/** 复用原生新建会话的 preset 选择通道，来源选择不写入后端。 */
export function harnessPresetId(sourceId) {
  return `harness:${sourceId}`
}

function combineSnapshots(stores, project) {
  let previous
  let snapshot
  return {
    getSnapshot() {
      const next = stores.map(store => store.getSnapshot())
      if (!previous || next.some((value, index) => value !== previous[index])) {
        snapshot = project(next)
        previous = next
      }
      return snapshot
    },
    subscribe(listener) {
      const stops = stores.map(store => store.subscribe(listener))
      return () => { for (const stop of stops) stop() }
    },
  }
}

function projectAddress(address, sessionId) {
  return address && { ...address, parentSessionId: sessionId(address.parentSessionId), childSessionId: sessionId(address.childSessionId) }
}

function projectList(snapshot, sourceId, sessionId) {
  const byId = Object.fromEntries(Object.entries(snapshot.byId).map(([id, row]) => [sessionId(id), {
    ...row, id: sessionId(row.id),
    ...(row.parentId !== undefined && { parentId: sessionId(row.parentId) }),
    projectionValues: { ...row.projectionValues, agentPreset: harnessPresetId(sourceId) },
  }]))
  const projectionsBySession = Object.fromEntries(Object.entries(snapshot.projectionsBySession).map(([id, projection]) => {
    const catalog = projection.values.subagentCatalog
    return [sessionId(id), catalog ? { ...projection, values: {
      ...projection.values, subagentCatalog: catalog.map(row => ({ ...row, id: sessionId(row.id) })),
    } } : projection]
  }))
  return { ids: snapshot.ids.map(sessionId), byId, projectionsBySession }
}

function projectWorkspace(workspace, sessionId, showWorkspaceId = sessionId) {
  if (workspace?.workspaceId === undefined) return workspace
  const workspaceId = showWorkspaceId(workspace.workspaceId)
  return workspaceId === workspace.workspaceId ? workspace : { ...workspace, workspaceId, sessionIds: workspace.sessionIds.map(sessionId) }
}

function projectSession(session, sessionId) {
  const methods = new WeakMap()
  const snapshot = combineSnapshots([session], ([value]) => ({
    ...value, sessionId: sessionId(value.sessionId),
    ...(value.subagent && { subagent: { ...value.subagent, address: projectAddress(value.subagent.address, sessionId) } }),
  }))
  // 保留来源对象作为方法接收者。原生动作、事件流和内部状态继续使用原 ID。
  return new Proxy({}, {
    get(_, key) {
      if (key === 'sessionId') return sessionId(session.sessionId)
      if (key === 'getSnapshot') return snapshot.getSnapshot
      const member = Reflect.get(session, key)
      if (typeof member !== 'function') return member
      if (!methods.has(member)) methods.set(member, member.bind(session))
      return methods.get(member)
    },
  })
}

function projectBindings(sourceId, baseId) {
  const sessionId = id => harnessSessionId(sourceId, id, baseId)
  const known = new WeakMap()
  return binding => {
    if (!binding || sourceId === baseId) return binding
    if (!known.has(binding)) known.set(binding, {
      ...binding, sessionId: sessionId(binding.sessionId), session: projectSession(binding.session, sessionId),
    })
    return known.get(binding)
  }
}

/** 给 DSH 界面提供一个目录和导航契约，引用和写操作由各来源自己持有。 */
export function createHarnessControllers(sources, restore, baseId = nativeSource) {
  const owners = new Map(sources.map(source => [source.id, { ...source,
    sessionId: id => harnessSessionId(source.id, id, baseId),
    workspaceId: id => baseId === 'codex' && source.id !== baseId
      ? standaloneExternalWorkspacePrefix + harnessSessionId(source.id, id, baseId) : harnessSessionId(source.id, id, baseId),
    projectBinding: projectBindings(source.id, baseId),
  }]))
  const native = owners.get(baseId)
  const external = [...owners.values()].filter(source => source.id !== baseId)
  const all = [native, ...external]
  const presets = new Map(all.map(source => [harnessPresetId(source.id), source]))

  function sessionIdentity(id) {
    const source = typeof id === 'string' && external.find(source => id.startsWith(sourcePrefix(source.id)))
    return source ? { sourceId: source.id, nativeId: id.slice(sourcePrefix(source.id).length) }
      : { sourceId: baseId, nativeId: id }
  }

  function workspaceIdentity(id) {
    if (baseId !== 'codex') return sessionIdentity(id)
    // 极简版的原生工作区使用 project: 和 directory:。ACP 可能沿用同名来源 ID。
    if (typeof id === 'string' && id.startsWith(standaloneExternalWorkspacePrefix)) {
      const source = sessionIdentity(id.slice(standaloneExternalWorkspacePrefix.length))
      if (source.sourceId !== baseId) return source
    }
    return { sourceId: baseId, nativeId: id }
  }

  function own(id, identity = sessionIdentity) {
    const { sourceId, nativeId } = identity(id)
    return [owners.get(sourceId), nativeId]
  }

  function scopeOwner(scope) {
    for (const source of all) {
      const id = source.sessions.scopeOf(scope)
      if (id !== undefined) return [source, id]
    }
    return []
  }

  const sessionStores = all.map(source => source.sessions.list)
  if (restore) sessionStores.push(restore)
  // 极简入口的 Codex 连接可独立离线，已有的 ACP 会话仍可使用原生导航。
  const phaseOf = (base, others) => baseId === 'codex' && others.some(snapshot => snapshot.phase === 'ready')
    ? 'ready' : base.phase
  const sessionList = combineSnapshots(sessionStores, ([dsh, ...other]) => {
    const ready = restore ? other.pop() : true
    const projected = other.map((snapshot, index) => projectList(snapshot, external[index].id, external[index].sessionId))
    const snapshots = [dsh, ...projected]
    return { ...dsh, phase: ready ? phaseOf(dsh, other) : 'pending', ids: snapshots.flatMap(snapshot => snapshot.ids),
      byId: Object.assign({}, ...snapshots.map(snapshot => snapshot.byId)),
      projectionsBySession: Object.assign({}, ...snapshots.map(snapshot => snapshot.projectionsBySession)),
    }
  })

  const workspaceList = combineSnapshots(all.map(source => source.workspaces.list), ([dsh, ...other]) => {
    const nativeItems = new Map(dsh.items.map(item => [item.workspaceId, item]))
    const nativePaths = new Map(dsh.items.map(item => [item.path, item.workspaceId]))
    const externalItems = []
    const archivedSessionIds = [...dsh.archivedSessionIds]
    const pinnedSessionIds = [...dsh.pinnedSessionIds]
    for (const [index, snapshot] of other.entries()) {
      const { sessionId, workspaceId } = external[index]
      archivedSessionIds.push(...snapshot.archivedSessionIds.map(sessionId))
      pinnedSessionIds.push(...snapshot.pinnedSessionIds.map(sessionId))
      for (const row of snapshot.items) {
        const workspace = projectWorkspace(row, sessionId, workspaceId)
        const displayId = nativePaths.get(row.path)
        if (displayId === undefined) externalItems.push(workspace)
        else {
          const nativeItem = nativeItems.get(displayId)
          nativeItems.set(displayId, { ...nativeItem, sessionIds: [...nativeItem.sessionIds, ...workspace.sessionIds] })
        }
      }
    }
    return { ...dsh, phase: phaseOf(dsh, other), items: [...nativeItems.values(), ...externalItems], archivedSessionIds, pinnedSessionIds }
  })

  function workspaceFor(source, id, namedSession) {
    if (id === undefined) return undefined
    const [owner, nativeId] = own(id, workspaceIdentity)
    const row = owner.workspaces.list.getSnapshot().items.find(item => item.workspaceId === nativeId)
    if (source === owner) return row
    const candidates = source.workspaces.list.getSnapshot().items.filter(item => item.path === row?.path)
    return candidates.find(item => item.sessionIds.includes(namedSession)) ?? candidates[0]
  }

  function reuseBlank(source, workspace, cwd, named, preset) {
    const { ids, byId } = source.sessions.list.getSnapshot()
    const archived = source.workspaces.list.getSnapshot().archivedSessionIds
    function reusable(id) {
      const row = byId[id]
      const currentPreset = row?.projectionValues?.agentPreset
      return row?.blank && !archived.includes(id) && (cwd === undefined || row.cwd === cwd)
        && (!workspace || workspace.sessionIds.includes(id))
        && (preset === undefined || typeof currentPreset !== 'string' || currentPreset === preset)
    }
    if (named !== undefined && (byId[named] === undefined || reusable(named))) return named
    return cwd === undefined ? undefined : ids.find(reusable)
  }

  function retain(target, options) {
    options.signal?.throwIfAborted()
    const [source, childId] = own(typeof target === 'string' ? target : target.childSessionId)
    let request = childId
    if (typeof target !== 'string') {
      const [parentSource, parentId] = own(target.parentSessionId)
      if (parentSource !== source) throw new Error('子会话与父会话属于不同来源。')
      request = { ...target, parentSessionId: parentId, childSessionId: childId }
    }
    const reference = source.sessions.retain(request, options)
    if (source === native) return reference
    const ready = reference.ready.then(source.projectBinding)
    void ready.catch(() => {})
    const release = () => reference.release()
    return { sessionId: source.sessionId(reference.sessionId), ready, release, [Symbol.dispose]: release,
      get binding() { return source.projectBinding(reference.binding) },
    }
  }

  async function mutateSession(id, action, ...parameters) {
    const [source, raw] = own(id)
    return source.workspaces[action](raw, ...parameters)
  }

  const sessions = {
    list: sessionList,
    binding(id) {
      const [source, raw] = own(id)
      return source.projectBinding(source.sessions.binding(raw))
    },
    scope(id) {
      const [source, raw] = own(id)
      return source.sessions.scope(raw)
    },
    scopeOf(scope) {
      const [source, raw] = scopeOwner(scope)
      return source?.sessionId(raw)
    },
    sessionOf(scope) {
      const [source, raw] = scopeOwner(scope)
      if (!source?.sessions.sessionOf(scope)) return undefined
      return source.projectBinding(source.sessions.binding(raw))?.session
    },
    retainInfo(id) {
      const [source, raw] = own(id)
      return source.sessions.retainInfo(raw)
    },
    subagentAddress(id) {
      const [source, raw] = own(id)
      const address = source.sessions.subagentAddress(raw)
      return source === native ? address : projectAddress(address, source.sessionId)
    },
    refreshProjections(id) {
      const [source, raw] = own(id)
      return source.sessions.refreshProjections(raw)
    },
    async refresh() {
      const [result] = await Promise.allSettled(all.map(async source => source.sessions.refresh?.()))
      if (result.status === 'rejected') throw result.reason
    },
    retain,
    async using(target, options, operation) {
      const reference = retain(target, options)
      try {
        await reference.ready
        return await operation(reference)
      } finally {
        reference.release()
      }
    },
    async create({ workspaceId, cwd, sessionId, agentPreset } = {}) {
      const [namedOwner, namedId] = sessionId === undefined ? [] : own(sessionId)
      const [workspaceOwner, rawWorkspaceId] = workspaceId === undefined ? [] : own(workspaceId, workspaceIdentity)
      const sourceChoice = presets.get(agentPreset)
      const source = sourceChoice ?? (agentPreset === undefined ? workspaceOwner ?? namedOwner ?? native : native)
      const workspace = workspaceFor(source, workspaceId, namedOwner === source ? namedId : undefined)
      const directory = cwd ?? workspace?.path ?? workspaceFor(workspaceOwner, workspaceId)?.path
      const targetWorkspaceId = workspace?.workspaceId ?? (workspaceOwner === source ? rawWorkspaceId : undefined)
      if (workspaceId !== undefined && targetWorkspaceId === undefined && directory === undefined) {
        throw new Error('找不到所选工作区的目录。')
      }
      const preset = sourceChoice ? undefined : agentPreset
      // 原生导航先选工作区里的空白会话。合并后这里再按真实来源选择可复用草稿。
      const blank = reuseBlank(source, workspace, directory, namedOwner === source ? namedId : undefined, preset)
      const created = await source.sessions.create({
        ...(targetWorkspaceId !== undefined && { workspaceId: targetWorkspaceId }),
        ...((cwd !== undefined || targetWorkspaceId === undefined) && directory !== undefined && { cwd: directory }),
        ...(blank !== undefined && { sessionId: blank }),
        ...(preset !== undefined && { agentPreset: preset }),
      })
      return source.sessionId(created)
    },
    searchResultLimit: all.reduce((sum, source) => sum + source.sessions.searchResultLimit, 0),
    async search(query, signal) {
      signal?.throwIfAborted()
      const results = await Promise.allSettled(all.map(async source => {
        const result = await source.sessions.search(query, signal)
        if (!result.ok) return result
        return { ok: true, value: { ...result.value, items: result.value.items.map(item => ({
          ...item, sessionId: source.sessionId(item.sessionId),
        })) } }
      }))
      signal?.throwIfAborted()
      const values = results.flatMap(result => result.status === 'fulfilled' && result.value.ok ? [result.value.value] : [])
      if (values.length) return { ok: true, value: {
        items: values.flatMap(value => value.items), hasMore: values.some(value => value.hasMore),
      } }
      const [failure] = results
      return failure.status === 'fulfilled' ? failure.value
        : { ok: false, error: { code: 'harness/search', message: String(failure.reason?.message ?? failure.reason) } }
    },
    async fork({ sessionId, onCreated, ...options }) {
      const [source, raw] = own(sessionId)
      const forked = await source.sessions.fork({ ...options, sessionId: raw,
        ...(onCreated && { onCreated: id => onCreated(source.sessionId(id)) }),
      })
      return source.sessionId(forked)
    },
  }

  const workspaces = {
    list: workspaceList,
    initializeDefault: signal => native.workspaces.initializeDefault(signal),
    create: input => native.workspaces.create(input),
    async rename(workspaceId, name) {
      const [source, raw] = own(workspaceId, workspaceIdentity)
      return projectWorkspace(await source.workspaces.rename(raw, name), source.sessionId, source.workspaceId)
    },
    delete(workspaceId) {
      const [source, raw] = own(workspaceId, workspaceIdentity)
      return source.workspaces.delete(raw)
    },
    insertBefore(workspaceId, beforeWorkspaceId) {
      const [source, raw] = own(workspaceId, workspaceIdentity)
      const [beforeOwner, before] = beforeWorkspaceId === undefined ? [] : own(beforeWorkspaceId, workspaceIdentity)
      return source.workspaces.insertBefore(raw, beforeOwner === source ? before : undefined)
    },
    async insertSessionBefore(workspaceId, sessionId, beforeSessionId) {
      const [source, raw] = own(sessionId)
      const workspace = workspaceFor(source, workspaceId, raw)
      const [beforeOwner, before] = beforeSessionId === undefined ? [] : own(beforeSessionId)
      if (!workspace || !source.workspaces.insertSessionBefore) return undefined
      const anchor = beforeOwner === source && workspace.sessionIds.includes(before) ? before : undefined
      return projectWorkspace(await source.workspaces.insertSessionBefore(workspace.workspaceId, raw, anchor), source.sessionId, source.workspaceId)
    },
    archiveSession: (id, options) => mutateSession(id, 'archiveSession', options),
    unarchiveSession: id => mutateSession(id, 'unarchiveSession'),
    pinSession: id => mutateSession(id, 'pinSession'),
    unpinSession: id => mutateSession(id, 'unpinSession'),
  }

  return { sessions, workspaces, sessionIdentity, workspaceIdentity }
}
