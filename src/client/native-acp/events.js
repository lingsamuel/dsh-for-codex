function appendChunk(blocks, type, text) {
  const last = blocks.at(-1)
  if (last?.type === type) last.text += text
  else blocks.push({ type, text })
}

function reasonOf({ stopReason, error }) {
  if (error) return { kind: 'error', error: { code: 'UNKNOWN', message: error.message ?? String(error) } }
  if (stopReason === 'cancelled') return { kind: 'aborted', reason: { kind: 'legacy' } }
  if (stopReason === 'refusal') return { kind: 'blocked' }
  if (stopReason === 'max_tokens') return { kind: 'max-tokens' }
  return { kind: 'completed' }
}

function toolOutput(call) {
  const text = call.content?.flatMap(item =>
    item.type === 'content' && item.content?.type === 'text' ? [item.content.text] : []).join('\n')
  return text || (call.rawOutput === undefined ? '' : typeof call.rawOutput === 'string' ? call.rawOutput : JSON.stringify(call.rawOutput))
}

/** 把 Agent 重放及在线更新交给同一原生 DSH 对话投影，按请求 ID 合并网页输入与 Agent 回显。 */
export function projectAcpEvents(log, status, provider) {
  const turns = []
  let turn
  function open(time, requestId) {
    turn = { time, requestId, items: [], tools: new Map() }
    turns.push(turn)
    return turn
  }
  function finish(time, reason) {
    if (!turn) return
    turn.end = { time, reason }
    turn = undefined
  }
  function textItem(kind, time, type, text) {
    const items = (turn ?? open(time)).items
    if (items.at(-1)?.kind !== kind) items.push({ kind, time, blocks: [] })
    appendChunk(items.at(-1).blocks, type, text)
  }
  for (const entry of log) {
    const { time } = entry
    if (entry.kind === 'prompt') {
      finish(time, { kind: 'completed' })
      open(time, entry.requestId)
      for (const part of entry.content) {
        if (part.type === 'text') textItem('user', time, 'text', part.text)
      }
      continue
    }
    if (entry.kind === 'done') {
      finish(time, reasonOf(entry))
      continue
    }
    if (entry.kind !== 'update') continue
    const update = entry.update
    switch (update.sessionUpdate) {
      case 'user_message_chunk':
        if (update.content?.type !== 'text' || (!entry.replay && turn?.requestId !== undefined)) break
        if (turn?.items.some(item => item.kind !== 'user')) finish(time, { kind: 'completed' })
        textItem('user', time, 'text', update.content.text)
        break
      case 'agent_message_chunk':
      case 'agent_thought_chunk':
        if (update.content?.type === 'text') textItem('assistant', time,
          update.sessionUpdate === 'agent_thought_chunk' ? 'reasoning' : 'text', update.content.text)
        break
      case 'tool_call':
      case 'tool_call_update': {
        const current = turn ?? open(time)
        const existing = current.tools.get(update.toolCallId)
        if (existing) {
          Object.assign(existing.call, update)
          existing.updatedAt = time
        } else {
          const item = { kind: 'tool', time, updatedAt: time, call: { ...update } }
          current.items.push(item)
          current.tools.set(update.toolCallId, item)
        }
        break
      }
    }
  }
  if (status === 'idle') finish(log.at(-1)?.time, { kind: 'completed' })

  const entries = []
  function emit(type, time, data, surfaceOp) {
    entries.push({ type: 'event', event: { type, time, data, seq: entries.length + 1, ...(surfaceOp && { surfaceOp }) } })
  }
  for (let index = 0; index < turns.length; index++) {
    const { time, items, requestId, end } = turns[index]
    const turn = index + 1
    let step = 1
    let usedStep = false
    emit('turn/start', time, { turn })
    emit('step/start', time, { turn, step })
    for (let index = 0; index < items.length; index++) {
      const item = items[index]
      const id = `acp:${turn}:${index}`
      if (item.kind === 'user') {
        emit('user/message', item.time, { id, role: 'user', content: item.blocks,
          source: { kind: 'user', ...(requestId !== undefined && { rpcId: requestId }) } }, 'append')
      } else if (item.kind === 'assistant') {
        if (usedStep) {
          emit('step/end', item.time, { turn, step })
          emit('step/start', item.time, { turn, step: ++step })
        }
        emit('assistant/message', item.time, { turn, step, stream: [],
          // ACP 重放不携带每条回复的模型。DSH 用空模型名表示没有可归因的用量。
          message: { id, role: 'assistant', content: item.blocks, source: { kind: 'model', provider, model: '' } },
        }, 'append')
        usedStep = true
      } else {
        const { call } = item
        const callId = `acp:${turn}:${call.toolCallId}`
        emit('tool/call', item.time, { turn, step, callId, name: call.title ?? call.toolCallId,
          arguments: JSON.stringify(call.rawInput ?? {}) })
        if (call.status === 'completed' || call.status === 'failed') {
          emit('tool/result', item.updatedAt, { turn, step, message: {
            id, role: 'tool', source: { kind: 'tool', callId }, toolCallId: callId,
            content: [{ type: 'text', text: toolOutput(call) }], isError: call.status === 'failed',
          } }, 'append')
        }
        usedStep = true
      }
    }
    if (end) {
      emit('step/end', end.time, { turn, step })
      emit('turn/end', end.time, { turn, reason: end.reason })
    }
  }
  return entries
}
