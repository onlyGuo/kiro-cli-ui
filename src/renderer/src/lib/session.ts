// Pure reducer from ACP `session/update` payloads to renderable session state.
// No DOM or Electron imports, so it runs under `node --test`.

import type { SteerState, ContentBlock, Item, PendingPermission, SessionState, ToolState } from './types.ts'

export function newSession(id: string, connId: string, cwd: string, init?: Partial<SessionState>): SessionState {
  return {
    id,
    connId,
    cwd,
    items: [],
    running: false,
    loading: false,
    configOptions: [],
    commands: [],
    suggestions: [],
    queue: [],
    cursors: {},
    seq: 0,
    ...init
  }
}

/** Depth-limited search for a key anywhere in a payload (for loosely specified _meta). */
export function findKey(obj: any, key: string, depth = 4): any {
  if (!obj || typeof obj !== 'object' || depth < 0) return undefined
  if (key in obj) return obj[key]
  for (const v of Object.values(obj)) {
    const r = findKey(v, key, depth - 1)
    if (r !== undefined) return r
  }
  return undefined
}

export function kiroMeta(u: any): any {
  return u?._meta?.kiro ?? {}
}

function nextId(s: SessionState, prefix: string): [string, number] {
  const seq = s.seq + 1
  return [`${prefix}-${seq}`, seq]
}

function push(s: SessionState, make: (id: string) => Item, prefix = 'i'): SessionState {
  const [id, seq] = nextId(s, prefix)
  return { ...s, seq, items: [...s.items, make(id)] }
}

function replaceAt(s: SessionState, idx: number, item: Item): SessionState {
  const items = s.items.slice()
  items[idx] = item
  return { ...s, items }
}

function blockText(b: ContentBlock | undefined): string | null {
  if (!b) return null
  if (b.type === 'text') return (b as any).text ?? ''
  return null
}

function findToolIdx(s: SessionState, toolCallId: string): number {
  for (let i = s.items.length - 1; i >= 0; i--) {
    const it = s.items[i]
    if (it.kind === 'tool' && it.tool.toolCallId === toolCallId) return i
  }
  return -1
}

function appendChunk(s: SessionState, kind: 'agent' | 'thought', u: any): SessionState {
  const text = blockText(u.content)
  const messageId: string | undefined = u.messageId ?? undefined
  const last = s.items[s.items.length - 1]
  const sameMessage = last && last.kind === kind && (!messageId || !last.messageId || last.messageId === messageId)
  if (text === null) {
    // Non-text agent content (images, resources) is kept alongside the text.
    if (kind === 'agent') {
      if (sameMessage && last.kind === 'agent') {
        return replaceAt(s, s.items.length - 1, { ...last, extra: [...(last.extra || []), u.content] })
      }
      return push(s, (id) => ({ kind: 'agent', id, text: '', messageId, extra: [u.content] }))
    }
    return s
  }
  if (sameMessage) {
    return replaceAt(s, s.items.length - 1, { ...(last as any), text: (last as any).text + text, messageId: messageId ?? (last as any).messageId })
  }
  return push(s, (id) => (kind === 'agent' ? { kind: 'agent', id, text, messageId } : { kind: 'thought', id, text, messageId }))
}

function appendUser(s: SessionState, u: any): SessionState {
  const replay = kiroMeta(u).replay === true
  // Live echoes of what we just sent are already shown; replayed history and
  // user messages that arrive while loading are rendered.
  if (!s.loading && !replay) return s
  const messageId: string | undefined = u.messageId ?? undefined
  const last = s.items[s.items.length - 1]
  if (last && last.kind === 'user' && !last.local && (!messageId || !last.messageId || last.messageId === messageId)) {
    const blocks = last.blocks.slice()
    const tail = blocks[blocks.length - 1]
    if (u.content?.type === 'text' && tail?.type === 'text') {
      blocks[blocks.length - 1] = { ...tail, text: (tail as any).text + u.content.text }
    } else blocks.push(u.content)
    return replaceAt(s, s.items.length - 1, { ...last, blocks })
  }
  return push(s, (id) => ({ kind: 'user', id, blocks: [u.content], messageId }))
}

function mergeTool(prev: ToolState | undefined, u: any): ToolState {
  const base: ToolState = prev ?? { toolCallId: u.toolCallId, title: u.title || 'Tool call', content: [], locations: [] }
  const next: ToolState = { ...base }
  if (u.title != null) next.title = u.title
  if (u.name != null) next.name = u.name
  if (u.kind != null) next.kind = u.kind
  if (u.status != null) next.status = u.status
  if (Array.isArray(u.content)) next.content = u.content
  if (Array.isArray(u.locations)) next.locations = u.locations
  if (u.rawInput !== undefined) next.rawInput = u.rawInput
  if (u.rawOutput !== undefined) next.rawOutput = u.rawOutput
  if (u._meta) next.meta = { ...(base.meta || {}), ...u._meta }
  return next
}

export function upsertTool(s: SessionState, u: any): SessionState {
  const idx = findToolIdx(s, u.toolCallId)
  if (idx >= 0) {
    const it = s.items[idx] as Extract<Item, { kind: 'tool' }>
    return replaceAt(s, idx, { ...it, tool: mergeTool(it.tool, u) })
  }
  return push(s, (id) => ({ kind: 'tool', id, tool: mergeTool(undefined, u) }), 't')
}

export function applyUpdate(s: SessionState, u: any): SessionState {
  if (!u || typeof u !== 'object') return s
  switch (u.sessionUpdate) {
    case 'user_message_chunk':
      return appendUser(s, u)
    case 'agent_message_chunk':
      return appendChunk(s, 'agent', u)
    case 'agent_thought_chunk':
      return appendChunk(s, 'thought', u)
    case 'tool_call':
    case 'tool_call_update':
      return upsertTool(s, u)
    case 'plan':
      return { ...s, plan: Array.isArray(u.entries) ? u.entries : [] }
    case 'plan_update': {
      const p = u.plan || {}
      if (p.type === 'items' || Array.isArray(p.entries)) return { ...s, plan: p.entries || [] }
      if (p.type === 'markdown') {
        const idx = s.items.findIndex((i) => i.kind === 'plan_doc')
        if (idx >= 0) return replaceAt(s, idx, { ...(s.items[idx] as any), content: p.content, path: p.path })
        return push(s, (id) => ({ kind: 'plan_doc', id, content: p.content, path: p.path }))
      }
      return s
    }
    case 'plan_removed':
      return { ...s, plan: null }
    case 'available_commands_update':
      return { ...s, commands: Array.isArray(u.availableCommands) ? u.availableCommands : [] }
    case 'current_mode_update':
      return s.modes ? { ...s, modes: { ...s.modes, currentModeId: u.currentModeId } } : { ...s, modes: { currentModeId: u.currentModeId, availableModes: [] } }
    case 'config_option_update':
      return { ...s, configOptions: Array.isArray(u.configOptions) ? u.configOptions : s.configOptions }
    case 'usage_update':
      return {
        ...s,
        usage: { used: u.used, size: u.size, cost: u.cost ?? null },
        contextPct: u.size ? Math.round((u.used / u.size) * 1000) / 10 : s.contextPct
      }
    case 'session_info_update':
      return applySessionInfo(s, u)
    case 'notice':
      return push(s, (id) => ({
        kind: 'notice',
        id,
        level: u.severity === 'error' ? 'error' : u.severity === 'warning' ? 'warning' : 'info',
        text: u.title
      }))
    case 'compaction_update': {
      const idx = s.items.findIndex((i) => i.kind === 'compaction' && i.id === `c-${u.compactionId}`)
      if (idx >= 0) {
        const it = s.items[idx] as Extract<Item, { kind: 'compaction' }>
        const summary = Array.isArray(u.summary) ? u.summary.map((b: any) => b.text || '').join('') : it.summary
        return replaceAt(s, idx, { ...it, status: u.status, error: u.error, summary })
      }
      return {
        ...s,
        items: [
          ...s.items,
          {
            kind: 'compaction',
            id: `c-${u.compactionId}`,
            status: u.status,
            error: u.error,
            summary: Array.isArray(u.summary) ? u.summary.map((b: any) => b.text || '').join('') : ''
          }
        ]
      }
    }
    case 'compaction_summary_chunk': {
      const idx = s.items.findIndex((i) => i.kind === 'compaction' && i.id === `c-${u.compactionId}`)
      const text = blockText(u.content) || ''
      if (idx < 0) return { ...s, items: [...s.items, { kind: 'compaction', id: `c-${u.compactionId}`, status: 'in_progress', summary: text }] }
      const it = s.items[idx] as Extract<Item, { kind: 'compaction' }>
      return replaceAt(s, idx, { ...it, summary: it.summary + text })
    }
    case 'prompt_suggestions_update':
      return { ...s, suggestions: Array.isArray(u.suggestions) ? u.suggestions.map((x: any) => x.prompt) : [] }
    case 'cursor_update': {
      const a = u.anchor || {}
      const key = a.messageId || a.toolCallId
      if (!key) return s
      // Prefer the cursor positioned before a user message: forking there
      // re-asks that message.
      const existing = s.cursors[key]
      if (existing && a.position !== 'before') return s
      return { ...s, cursors: { ...s.cursors, [key]: u.cursorId } }
    }
    case 'session_rewound':
      return push(s, (id) => ({ kind: 'notice', id, level: 'info', text: 'Session rewound to an earlier point.' }))
    case 'subagent_update': {
      const idx = s.items.findIndex((i) => i.kind === 'subagent' && i.sessionId === u.sessionId)
      const state = u.state?.state
      if (idx >= 0) {
        const it = s.items[idx] as Extract<Item, { kind: 'subagent' }>
        return replaceAt(s, idx, { ...it, title: u.title ?? it.title, state: state ?? it.state })
      }
      return push(s, (id) => ({ kind: 'subagent', id, sessionId: u.sessionId, title: u.title, state }))
    }
    case 'session_message':
    case 'session_message_chunk': {
      const text =
        u.sessionUpdate === 'session_message'
          ? (u.content || []).map((b: any) => b.text || '').join('')
          : blockText(u.content) || ''
      const idx = s.items.findIndex((i) => i.kind === 'message' && i.messageId === u.messageId)
      if (idx >= 0) {
        const it = s.items[idx] as Extract<Item, { kind: 'message' }>
        return replaceAt(s, idx, { ...it, text: u.sessionUpdate === 'session_message' ? text || it.text : it.text + text })
      }
      return push(s, (id) => ({
        kind: 'message',
        id,
        messageId: u.messageId,
        text,
        from: u.senderSessionId,
        to: u.recipientSessionId
      }))
    }
    default:
      return s
  }
}

function applySessionInfo(s: SessionState, u: any): SessionState {
  let next = s
  if (u.title !== undefined) next = { ...next, title: u.title }
  if (u.updatedAt !== undefined) next = { ...next, updatedAt: u.updatedAt }
  const k = kiroMeta(u)
  switch (k.kind) {
    case 'context_usage': {
      const pct = findKey(k, 'usagePercentage') ?? findKey(u, 'usagePercentage')
      if (typeof pct === 'number') next = { ...next, contextPct: pct }
      break
    }
    case 'turn_completion':
      next = { ...next, lastTurn: k }
      break
    case 'steering_queued':
      next = markSteer(next, k.messageId, 'queued', typeof k.content === 'string' ? k.content : undefined)
      break
    case 'steering_injected':
      next = markSteer(next, k.messageId, 'delivered')
      break
    case 'steering_cleared':
      // Sent at the end of every turn; undelivered messages are handled there.
      break
    default:
      if (typeof k.kind === 'string' && /summar|compact/i.test(k.kind)) {
        const label = String(k.kind).replace(/_/g, ' ')
        next = push(next, (id) => ({ kind: 'notice', id, level: 'info', text: `Context ${label}` }))
      }
  }
  return next
}

export function attachPermission(s: SessionState, perm: PendingPermission): SessionState {
  const tc = perm.toolCall || {}
  const idx = tc.toolCallId ? findToolIdx(s, tc.toolCallId) : -1
  if (idx >= 0) {
    const it = s.items[idx] as Extract<Item, { kind: 'tool' }>
    return replaceAt(s, idx, { ...it, tool: { ...mergeTool(it.tool, tc), permission: perm } })
  }
  if (tc.toolCallId) {
    // Create the tool card so the approval sits on it.
    const withTool = upsertTool(s, { ...tc, title: tc.title || 'Tool call' })
    return attachPermission(withTool, perm)
  }
  return push(s, (id) => ({ kind: 'permission', id, perm }), 'p')
}

export function resolvePermission(s: SessionState, key: string, label: string): SessionState {
  let changed = false
  const items = s.items.map((it) => {
    if (it.kind === 'tool' && it.tool.permission?.key === key) {
      changed = true
      return { ...it, tool: { ...it.tool, permission: { ...it.tool.permission, resolved: label } } }
    }
    if (it.kind === 'permission' && it.perm.key === key) {
      changed = true
      return { ...it, perm: { ...it.perm, resolved: label } }
    }
    return it
  })
  return changed ? { ...s, items } : s
}

export function pendingPermissions(s: SessionState): PendingPermission[] {
  const out: PendingPermission[] = []
  for (const it of s.items) {
    if (it.kind === 'tool' && it.tool.permission && !it.tool.permission.resolved) out.push(it.tool.permission)
    if (it.kind === 'permission' && !it.perm.resolved) out.push(it.perm)
  }
  return out
}

export function addNotice(s: SessionState, level: 'info' | 'warning' | 'error', text: string, detail?: string): SessionState {
  return push(s, (id) => ({ kind: 'notice', id, level, text, detail }))
}

export function addUser(s: SessionState, blocks: ContentBlock[]): SessionState {
  return push(s, (id) => ({ kind: 'user', id, blocks, local: true }), 'u')
}

export function addTurnEnd(s: SessionState, stopReason: string | undefined, elapsedMs: number): SessionState {
  return push(s, (id) => ({ kind: 'turn', id, stopReason, elapsedMs, summary: s.lastTurn }), 'e')
}

/** Markdown transcript of the visible conversation (for /copy and /transcript). */
export function transcript(s: SessionState): string {
  const out: string[] = [`# ${s.title || 'Kiro session'}`, '', `Session: ${s.id}`, `Workspace: ${s.cwd}`, '']
  for (const it of s.items) {
    if (it.kind === 'user') out.push('**You:**', '', it.blocks.map(describeBlock).join('\n'), '')
    else if (it.kind === 'agent') out.push('**Kiro:**', '', it.text, '')
    else if (it.kind === 'tool') out.push(`> Tool: ${it.tool.title} (${it.tool.status || 'pending'})`, '')
    else if (it.kind === 'notice') out.push(`> ${it.text}`, '')
  }
  return out.join('\n')
}

export function describeBlock(b: ContentBlock): string {
  if (b.type === 'text') return (b as any).text
  if (b.type === 'image') return '[image]'
  if (b.type === 'resource_link') return `@${(b as any).name}`
  if (b.type === 'resource') return `@${(b as any).resource?.uri}`
  return `[${b.type}]`
}

/** The line naming an attached file in a prompt's text. */
export function attachNote(path: string): string {
  return `[Attached file: ${path}]`
}

/** The path in an attachment line, or null for any other line. */
export function attachedPath(line: string): string | null {
  return /^\[Attached file: (.+)\]$/.exec(line)?.[1] ?? null
}

/** Text of a message sent while a turn runs; kiro-cli only takes plain text. */
export function steerText(blocks: ContentBlock[]): string | null {
  if (!blocks.length || blocks.some((b) => b.type !== 'text')) return null
  const text = blocks.map((b) => (b as any).text as string).join('\n').trim()
  return text || null
}

/**
 * Updates a steered message. Matched by kiro-cli's id, or, before the id is
 * known, as the oldest message still sending with the same text.
 */
export function markSteer(s: SessionState, steerId: string | undefined, state: SteerState['state'], text?: string): SessionState {
  const rank = { sending: 0, queued: 1, delivered: 2, dropped: 2 }
  let idx = s.items.findIndex((i) => i.kind === 'user' && i.steer?.id && i.steer.id === steerId)
  if (idx < 0) idx = s.items.findIndex((i) => i.kind === 'user' && i.steer?.state === 'sending' && (text === undefined || steerText(i.blocks) === text.trim()))
  if (idx < 0) return s
  const it = s.items[idx] as Extract<Item, { kind: 'user' }>
  // Notifications and the request's reply can arrive in either order.
  if (rank[state] < rank[it.steer!.state]) return steerId && !it.steer!.id ? replaceAt(s, idx, { ...it, steer: { ...it.steer!, id: steerId } }) : s
  return replaceAt(s, idx, { ...it, steer: { id: steerId ?? it.steer!.id, state } })
}

/** The model appends "[STEERING steer-…: …]" after using a steered message. */
const STEER_NOTE = /\s*\[STEERING steer-[^\]\n]*(?:\]|$)/g
export function stripSteerNotes(text: string): string {
  return text.includes('[STEERING') ? text.replace(STEER_NOTE, '') : text
}
