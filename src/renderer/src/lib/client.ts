// ACP client behaviour: connection lifecycle, sessions, prompts, permissions
// and Kiro extension routing. All protocol state lands in the zustand store.

import type { AcpEvent, ApprovalPreset, McpServerSpec, RpcError, WorkspacePref } from '../../../shared/ipc'
import { api, basename, cli } from './api'
import { employeeOfSession, openEmployee } from './employees'
import { markSeen } from './smooth'
import {
  addNotice,
  addTurnEnd,
  addUser,
  applyUpdate,
  attachPermission,
  newSession,
  pendingPermissions,
  resolvePermission,
  steerText
} from './session'
import { get, openTerminal, patchConn, patchSession, set, toast, type ConnInfo, type SessionSummary } from './store'
import type { ContentBlock, Item, PendingPermission, SessionState } from './types'
import { t, tk } from './i18n'
import { parseUsage } from './usage'

const CLIENT_VERSION = '0.1.0'
const AUTH_REQUIRED = -32000

export class RpcFailure extends Error {
  constructor(readonly error: RpcError) {
    super(error.message)
  }
}

export async function request<T = any>(connId: string, method: string, params: unknown): Promise<T> {
  const r = await api.acp.request(connId, method, params)
  if (!r.ok) throw new RpcFailure(r.error)
  return r.result as T
}

function isAuthError(e: unknown): boolean {
  if (!(e instanceof RpcFailure)) return false
  return e.error.code === AUTH_REQUIRED || /auth/i.test(e.error.message)
}

// ---------------------------------------------------------------------------
// Capability helpers

export function caps(connId: string | undefined): any {
  return (connId && get().conns[connId]?.init?.agentCapabilities) || {}
}

export function hasExt(connId: string | undefined, method: string): boolean {
  return !!connId && (get().conns[connId]?.extMethods || []).includes(method)
}

export function sessionCap(connId: string | undefined, name: string): boolean {
  const sc = caps(connId).sessionCapabilities || {}
  return sc[name] != null
}

function presetIds(p: ApprovalPreset): string[] {
  switch (p) {
    case 'read':
      return ['read-workspace', 'read-only-shell']
    case 'auto':
      return ['edit-workspace', 'dev-shell']
    case 'full':
      return ['allow-all']
    default:
      return []
  }
}

let computerSpec: Promise<McpServerSpec | null> | null = null

/** MCP servers this app adds to every session it opens. */
async function sessionMcp(): Promise<McpServerSpec[]> {
  if (!get().prefs?.computerUse) return []
  computerSpec ??= api.computer.server().catch(() => null)
  const spec = await computerSpec
  return spec ? [spec] : []
}

/** Global session prefs with the workspace's overrides applied. */
export function effectivePrefs(cwd: string | null | undefined) {
  const prefs = get().prefs
  const ws = cwd ? prefs?.workspaces.find((w) => w.path === cwd) : undefined
  return {
    approvalPreset: ws?.approvalPreset ?? prefs?.approvalPreset ?? 'ask',
    sandbox: ws?.sandbox ?? prefs?.sandbox ?? 'default'
  }
}

function kiroSessionMeta(connId: string, extra: Record<string, unknown> = {}) {
  const prefs = effectivePrefs(get().conns[connId]?.cwd)
  const kiro: Record<string, unknown> = { ...extra }
  const presets = presetIds(prefs.approvalPreset)
  if (presets.length) kiro.policyPreset = presets
  const sandboxCap = caps(connId)?._meta?.kiro?.sessionSandbox === true
  if (sandboxCap && prefs.sandbox !== 'default') kiro.localSandbox = prefs.sandbox === 'on'
  return Object.keys(kiro).length ? { _meta: { kiro } } : {}
}

// ---------------------------------------------------------------------------
// Connections

export async function connect(cwd: string, force = false): Promise<string> {
  const st = get()
  const existing = st.connByCwd[cwd]
  if (existing && !force) {
    const c = st.conns[existing]
    if (c && (c.status === 'ready' || c.status === 'connecting')) {
      await waitReady(existing)
      return existing
    }
  }
  const trust = st.prefs?.workspaces.find((w) => w.path === cwd)?.trust || 'trusted'
  const id = await api.acp.connect({ cwd, trust })
  const info: ConnInfo = { id, cwd, trust, status: 'connecting', stderr: '', extMethods: [], events: [] }
  set((s) => ({ conns: { ...s.conns, [id]: info }, connByCwd: { ...s.connByCwd, [cwd]: id } }))
  try {
    const init = await request(id, 'initialize', {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        auth: { terminal: true },
        _meta: {
          'terminal-auth': true,
          kiro: { openExternalUrl: true, compactionUpdates: true }
        }
      },
      clientInfo: { name: 'super-claude', title: 'Super Claude', version: CLIENT_VERSION }
    })
    const extMethods: string[] = init?.agentCapabilities?._meta?.kiro?.extensionMethods || []
    patchConn(id, { status: 'ready', init, extMethods })
  } catch (e: any) {
    patchConn(id, { status: isAuthError(e) ? 'auth' : 'error', error: e.message })
    throw e
  }
  return id
}

function waitReady(connId: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const check = () => {
      const c = get().conns[connId]
      if (!c) return reject(new Error('Connection closed'))
      if (c.status === 'ready') return resolve()
      if (c.status !== 'connecting') return reject(new Error(c.error || c.status))
      setTimeout(check, 50)
    }
    check()
  })
}

export async function reconnect(cwd: string) {
  const old = get().connByCwd[cwd]
  if (old) await api.acp.disconnect(old)
  const id = await connect(cwd, true)
  const active = get().activeSessionId
  const s = active ? get().sessions[active] : null
  if (s && s.cwd === cwd) await loadSession(cwd, s.id, true)
  return id
}

export async function authenticate(connId: string, method: any) {
  const c = get().conns[connId]
  if (!c) return
  if (method?.type === 'terminal') {
    openTerminal(method.args?.length ? method.args : ['login'], c.cwd, method.name || 'Log in to Kiro')
    return
  }
  try {
    await request(connId, 'authenticate', { methodId: method.id })
    patchConn(connId, { status: 'ready', error: undefined })
    toast(t('Signed in'))
  } catch (e: any) {
    toast(e.message, 'error')
  }
}

// ---------------------------------------------------------------------------
// Sessions

function sessionFromResult(id: string, connId: string, cwd: string, r: any, loading = false): SessionState {
  return newSession(id, connId, cwd, {
    modes: r?.modes ?? null,
    configOptions: r?.configOptions ?? [],
    loading
  })
}

export async function newChat(cwd: string, firstPrompt?: ContentBlock[]): Promise<string | null> {
  touchWorkspace(cwd)
  let connId: string
  try {
    connId = await connect(cwd)
  } catch (e: any) {
    set({ activeCwd: cwd, activeSessionId: null, view: 'chat' })
    if (!isAuthError(e)) toast(t('Could not start kiro-cli acp: {error}', { error: e.message }), 'error')
    return null
  }
  let r: any
  try {
    r = await request(connId, 'session/new', { cwd, mcpServers: await sessionMcp(), ...kiroSessionMeta(connId) })
  } catch (e: any) {
    if (isAuthError(e)) patchConn(connId, { status: 'auth', error: e.message })
    else toast(t('Could not create a session: {error}', { error: e.message }), 'error')
    set({ activeCwd: cwd, activeSessionId: null, view: 'chat' })
    return null
  }
  const s = sessionFromResult(r.sessionId, connId, cwd, r)
  set((st) => ({
    sessions: { ...st.sessions, [s.id]: s },
    activeSessionId: s.id,
    activeCwd: cwd,
    view: 'chat'
  }))
  addToList(cwd, { sessionId: s.id, cwd, title: null, updatedAt: new Date().toISOString() })
  if (firstPrompt?.length) await sendPrompt(s.id, firstPrompt)
  return s.id
}

// History that session/load replays, held back until the load finishes so
// the transcript renders once instead of once per replayed update.
const replay = new Map<string, any[]>()

/** Applies the held-back history in one store update and ends loading. */
function finishLoad(sessionId: string, patch: (x: SessionState) => SessionState = (x) => x) {
  const updates = replay.get(sessionId) || []
  replay.delete(sessionId)
  patchSession(sessionId, (x) => {
    let next = x
    for (const u of updates) next = applyUpdate(next, u)
    next = patch({ ...next, loading: false })
    // History is not new: no entrance animation for it.
    markSeen(next.items.map((i) => i.id))
    return next
  })
}

export async function loadSession(cwd: string, sessionId: string, force = false) {
  // A digital employee's session opens with the employee: kiro-cli leases a
  // session to one process, so loading it here would block its next run.
  const owner = employeeOfSession(sessionId)
  if (owner) return openEmployee(owner.id)
  const existing = get().sessions[sessionId]
  const conn = existing && get().conns[existing.connId]
  if (existing && conn?.status === 'ready' && !force) {
    set({ activeSessionId: sessionId, activeCwd: cwd, view: 'chat' })
    return
  }
  touchWorkspace(cwd)
  let connId: string
  try {
    connId = await connect(cwd)
  } catch (e: any) {
    if (!isAuthError(e)) toast(e.message, 'error')
    set({ activeCwd: cwd, activeSessionId: null, view: 'chat' })
    return
  }
  const summary = get().lists[cwd]?.items.find((x) => x.sessionId === sessionId)
  const s = newSession(sessionId, connId, cwd, { loading: true, title: summary?.title })
  replay.set(sessionId, [])
  set((st) => ({ sessions: { ...st.sessions, [sessionId]: s }, activeSessionId: sessionId, activeCwd: cwd, view: 'chat' }))
  try {
    const r = await request(connId, 'session/load', { sessionId, cwd, mcpServers: await sessionMcp(), ...kiroSessionMeta(connId) })
    finishLoad(sessionId, (x) => ({
      ...x,
      modes: r?.modes ?? x.modes,
      configOptions: r?.configOptions ?? x.configOptions
    }))
  } catch (e: any) {
    finishLoad(sessionId, (x) => addNotice(x, 'error', t('Could not load session: {error}', { error: e.message })))
  }
}

export async function refreshList(cwd: string) {
  set((st) => ({ lists: { ...st.lists, [cwd]: { items: st.lists[cwd]?.items || [], loading: true } } }))
  try {
    const connId = await connect(cwd)
    const items: SessionSummary[] = []
    let cursor: string | undefined
    for (let page = 0; page < 10; page++) {
      const r = await request(connId, 'session/list', cursor ? { cwd, cursor } : { cwd })
      for (const x of r?.sessions || []) if (!x.cwd || x.cwd === cwd) items.push(x)
      cursor = r?.nextCursor || undefined
      if (!cursor) break
    }
    items.sort((a, b) => Date.parse(b.updatedAt || '0') - Date.parse(a.updatedAt || '0'))
    set((st) => ({ lists: { ...st.lists, [cwd]: { items, loading: false, more: !!cursor } } }))
  } catch (e: any) {
    set((st) => ({ lists: { ...st.lists, [cwd]: { items: st.lists[cwd]?.items || [], loading: false, error: e.message } } }))
  }
}

/** False only when a complete list of the workspace's sessions does not have it. */
export async function sessionListed(cwd: string, sessionId: string): Promise<boolean> {
  await refreshList(cwd)
  const l = get().lists[cwd]
  return !l || !!l.error || !!l.more || l.items.some((x) => x.sessionId === sessionId)
}

function addToList(cwd: string, s: SessionSummary) {
  set((st) => {
    const l = st.lists[cwd] || { items: [], loading: false }
    if (l.items.some((x) => x.sessionId === s.sessionId)) return {}
    return { lists: { ...st.lists, [cwd]: { ...l, items: [s, ...l.items] } } }
  })
}

export async function renameSession(sessionId: string, title: string) {
  const s = get().sessions[sessionId]
  const cwd = s?.cwd || get().activeCwd
  const connId = s?.connId || (cwd ? get().connByCwd[cwd] : undefined)
  if (!connId) return
  try {
    if (sessionCap(connId, 'title')) await request(connId, 'session/set_title', { sessionId, title })
    else if (hasExt(connId, '_kiro/session/rename')) await request(connId, '_kiro/session/rename', { sessionId, title })
    else throw new Error(t('This kiro-cli does not support renaming sessions over ACP'))
    if (s) patchSession(sessionId, (x) => ({ ...x, title }))
    if (cwd)
      set((st) => {
        const l = st.lists[cwd]
        if (!l) return {}
        return { lists: { ...st.lists, [cwd]: { ...l, items: l.items.map((i) => (i.sessionId === sessionId ? { ...i, title } : i)) } } }
      })
  } catch (e: any) {
    toast(e.message, 'error')
  }
}

export async function deleteSession(cwd: string, sessionId: string) {
  const connId = get().connByCwd[cwd]
  try {
    if (connId && sessionCap(connId, 'delete')) await request(connId, 'session/delete', { sessionId })
    else await cli(['chat', '--delete-session', sessionId], cwd)
    set((st) => {
      const sessions = { ...st.sessions }
      delete sessions[sessionId]
      const l = st.lists[cwd]
      return {
        sessions,
        activeSessionId: st.activeSessionId === sessionId ? null : st.activeSessionId,
        lists: l ? { ...st.lists, [cwd]: { ...l, items: l.items.filter((i) => i.sessionId !== sessionId) } } : st.lists
      }
    })
    toast(t('Session deleted'))
  } catch (e: any) {
    toast(e.message, 'error')
  }
}

export async function forkSession(sessionId: string, cursorId?: string) {
  const s = get().sessions[sessionId]
  if (!s) return
  if (!sessionCap(s.connId, 'fork')) return toast(t('This kiro-cli does not advertise session/fork'), 'warning')
  try {
    const r = await request(s.connId, 'session/fork', {
      sessionId,
      cwd: s.cwd,
      mcpServers: await sessionMcp(),
      ...(cursorId ? { cursorId } : {}),
      ...kiroSessionMeta(s.connId)
    })
    addToList(s.cwd, { sessionId: r.sessionId, cwd: s.cwd, title: s.title ? `${s.title} (fork)` : null })
    await loadSession(s.cwd, r.sessionId, true)
    toast(t('Forked into a new session'))
  } catch (e: any) {
    toast(t('Fork failed: {error}', { error: e.message }), 'error')
  }
}

export async function rewindSession(sessionId: string, cursorId: string) {
  const s = get().sessions[sessionId]
  if (!s) return
  try {
    await request(s.connId, 'session/rewind', { sessionId, cursorId })
    await loadSession(s.cwd, sessionId, true)
  } catch (e: any) {
    toast(t('Rewind failed: {error}', { error: e.message }), 'error')
  }
}

// ---------------------------------------------------------------------------
// Prompts

/**
 * Sends a message while a turn runs. Plain text goes to kiro-cli, which hands
 * it to the agent at its next step; the turn carries on. Messages with images
 * or files, or when kiro-cli refuses, wait in the local queue for the turn to end.
 */
async function steer(sessionId: string, blocks: ContentBlock[]) {
  const s = get().sessions[sessionId]!
  const text = steerText(blocks)
  const queue = () => patchSession(sessionId, (x) => ({ ...x, queue: [...x.queue, { id: `q${Date.now()}`, blocks }] }))
  if (!text || get().conns[s.connId]?.noSteer) {
    if (!text) toast(t('Messages with images or files are sent after the current turn.'))
    return queue()
  }
  let mine = ''
  patchSession(sessionId, (x) => {
    const n = addUser(x, blocks)
    const it = n.items[n.items.length - 1] as Extract<Item, { kind: 'user' }>
    mine = it.id
    return replaceItem(n, it.id, { ...it, steer: { state: 'sending' } })
  })
  try {
    const r = await request(s.connId, '_session/steer', { sessionId, message: text })
    patchSession(sessionId, (x) => {
      const it = x.items.find((i) => i.id === mine)
      if (it?.kind !== 'user' || !it.steer) return x
      const id = typeof r?.messageId === 'string' ? r.messageId : undefined
      return it.steer.state === 'sending' ? replaceItem(x, mine, { ...it, steer: { id, state: 'queued' } }) : id && !it.steer.id ? replaceItem(x, mine, { ...it, steer: { ...it.steer, id } }) : x
    })
  } catch (e: any) {
    // Older kiro-cli: no steering. Queue this and later messages instead.
    if (e?.code === -32601) patchConn(s.connId, { noSteer: true })
    patchSession(sessionId, (x) => ({ ...x, items: x.items.filter((i) => i.id !== mine) }))
    queue()
  }
}

function replaceItem(s: SessionState, id: string, item: Item): SessionState {
  return { ...s, items: s.items.map((i) => (i.id === id ? item : i)) }
}

/**
 * At the end of a turn, kiro-cli drops steered messages the agent never saw.
 * Unless the user stopped the turn, send them as the next prompt.
 */
function takeUndelivered(sessionId: string, stopped: boolean): ContentBlock[] {
  let blocks: ContentBlock[] = []
  patchSession(sessionId, (x) => {
    const left = x.items.filter((i): i is Extract<Item, { kind: 'user' }> => i.kind === 'user' && !!i.steer && (i.steer.state === 'sending' || i.steer.state === 'queued'))
    if (!left.length) return x
    if (stopped) return { ...x, items: x.items.map((i) => (left.includes(i as any) ? { ...(i as any), steer: { ...(i as any).steer, state: 'dropped' } } : i)) }
    blocks = [{ type: 'text', text: left.map((i) => steerText(i.blocks)).join('\n\n') }]
    // They show again as the next prompt.
    return { ...x, items: x.items.filter((i) => !left.includes(i as any)) }
  })
  return blocks
}

export async function sendPrompt(sessionId: string, blocks: ContentBlock[]) {
  const s = get().sessions[sessionId]
  if (!s || !blocks.length) return
  if (s.running) return steer(sessionId, blocks)
  const started = Date.now()
  let stopReason: string | undefined
  patchSession(sessionId, (x) => ({ ...addUser(x, blocks), running: true, turnStartedAt: started, suggestions: [], lastTurn: undefined }))
  try {
    const r = await request(s.connId, 'session/prompt', { sessionId, prompt: blocks })
    stopReason = r?.stopReason
    patchSession(sessionId, (x) => {
      let n = addTurnEnd({ ...x, running: false }, r?.stopReason, Date.now() - started)
      if (r?.stopReason === 'refusal') n = addNotice(n, 'warning', t('The model declined to respond to this request.'))
      if (r?.stopReason === 'max_tokens') n = addNotice(n, 'warning', t('The response hit the maximum token limit.'))
      if (r?.stopReason === 'max_turn_requests') n = addNotice(n, 'warning', t('The turn hit the maximum number of model requests.'))
      return n
    })
  } catch (e: any) {
    stopReason = 'error'
    patchSession(sessionId, (x) => addNotice({ ...x, running: false }, 'error', e.message, e.error?.data ? JSON.stringify(e.error.data, null, 2) : undefined))
    if (isAuthError(e)) patchConn(s.connId, { status: 'auth', error: e.message })
  }
  // Clear any approvals the turn left behind and drain the local queue.
  for (const p of pendingPermissions(get().sessions[sessionId]!)) respondPermission(p, null)
  // A finished turn consumes credits, so refresh the meter.
  void refreshUsage(s.cwd)
  const carry = takeUndelivered(sessionId, stopReason === 'cancelled' || stopReason === 'error')
  if (carry.length) patchSession(sessionId, (x) => ({ ...x, queue: [{ id: `q${Date.now()}`, blocks: carry }, ...x.queue] }))
  const after = get().sessions[sessionId]
  if (after && after.queue.length && !after.running) {
    const [head, ...rest] = after.queue
    patchSession(sessionId, (x) => ({ ...x, queue: rest }))
    await sendPrompt(sessionId, head.blocks)
  }
}

export function cancelTurn(sessionId: string) {
  const s = get().sessions[sessionId]
  if (!s) return
  for (const p of pendingPermissions(s)) respondPermission(p, null)
  api.acp.notify(s.connId, 'session/cancel', { sessionId })
}

export function removeQueued(sessionId: string, id: string) {
  patchSession(sessionId, (x) => ({ ...x, queue: x.queue.filter((q) => q.id !== id) }))
}

/** Reply to session/request_permission. `optionId === null` cancels. */
export function respondPermission(p: PendingPermission, optionId: string | null, consent?: Record<string, unknown>) {
  if (p.resolved) return
  const opt = p.options.find((o) => o.optionId === optionId)
  const result =
    optionId === null
      ? { outcome: { outcome: 'cancelled' } }
      : { outcome: { outcome: 'selected', optionId }, ...(consent ? { _meta: { kiro: { consent } } } : {}) }
  api.acp.respond(p.connId, p.reqId, result)
  patchSession(p.sessionId, (x) => resolvePermission(x, p.key, opt ? opt.name : 'Cancelled'))
}

export async function setMode(sessionId: string, modeId: string) {
  const s = get().sessions[sessionId]
  if (!s) return
  const prev = s.modes?.currentModeId
  patchSession(sessionId, (x) => (x.modes ? { ...x, modes: { ...x.modes, currentModeId: modeId } } : x))
  try {
    await request(s.connId, 'session/set_mode', { sessionId, modeId })
  } catch (e: any) {
    patchSession(sessionId, (x) => (x.modes && prev ? { ...x, modes: { ...x.modes, currentModeId: prev } } : x))
    toast(t('Could not switch mode: {error}', { error: e.message }), 'error')
  }
}

export async function setConfig(sessionId: string, configId: string, value: string | boolean) {
  const s = get().sessions[sessionId]
  if (!s) return
  const params: any = { sessionId, configId, value }
  if (typeof value === 'boolean') params.type = 'boolean'
  try {
    const r = await request(s.connId, 'session/set_config_option', params)
    patchSession(sessionId, (x) => ({
      ...x,
      configOptions: Array.isArray(r?.configOptions)
        ? r.configOptions
        : x.configOptions.map((o) => (o.id === configId ? { ...o, currentValue: value } : o))
    }))
  } catch (e: any) {
    toast(t('Could not change {option}: {error}', { option: configId, error: e.message }), 'error')
  }
}

/** Call an advertised Kiro extension method with the active session's context. */
export async function ext<T = any>(connId: string, method: string, params: unknown): Promise<T> {
  if (!hasExt(connId, method)) throw new Error(t('{method} is not advertised by this kiro-cli', { method }))
  return request<T>(connId, method, params)
}

/**
 * Load account credits and plan. The TUI's /usage makes this call too, but
 * kiro-cli does not list it in extensionMethods, so it is called directly.
 * Usage is per account, so one snapshot serves every workspace.
 */
export async function refreshUsage(cwd?: string): Promise<void> {
  const target = cwd ?? get().activeCwd
  if (!target || get().usage.loading) return
  set((s) => ({ usage: { ...s.usage, loading: true } }))
  try {
    const connId = await connect(target)
    const raw = await request(connId, '_kiro/account/getUsage', {})
    set({ usage: { data: parseUsage(raw), loading: false, fetchedAt: Date.now() } })
  } catch (e: any) {
    set((s) => ({ usage: { ...s.usage, loading: false, error: e?.message || String(e) } }))
  }
}

// ---------------------------------------------------------------------------
// Workspaces

export async function addWorkspace(path: string) {
  const prefs = get().prefs!
  const exists = prefs.workspaces.find((w) => w.path === path)
  const workspaces = exists
    ? prefs.workspaces.map((w) => (w.path === path ? { ...w, lastOpened: Date.now() } : w))
    : [{ path, name: basename(path), trust: 'trusted' as const, lastOpened: Date.now() }, ...prefs.workspaces]
  set({ prefs: await api.prefs.set({ workspaces }) })
}

function touchWorkspace(cwd: string) {
  const prefs = get().prefs
  if (prefs && !prefs.workspaces.some((w) => w.path === cwd)) addWorkspace(cwd)
}

export async function removeWorkspace(path: string) {
  const prefs = get().prefs!
  const connId = get().connByCwd[path]
  if (connId) await api.acp.disconnect(connId)
  set({ prefs: await api.prefs.set({ workspaces: prefs.workspaces.filter((w) => w.path !== path) }) })
  set((st) => ({ activeCwd: st.activeCwd === path ? null : st.activeCwd }))
}

export async function setTrust(path: string, trust: 'trusted' | 'untrusted') {
  await updateWorkspace(path, { trust })
}

/** Saves workspace settings. A trust change restarts the agent process. */
export async function updateWorkspace(path: string, patch: Partial<Omit<WorkspacePref, 'path'>>) {
  const prefs = get().prefs!
  const before = prefs.workspaces.find((w) => w.path === path)
  if (!before) return
  const next: WorkspacePref = { ...before, ...patch }
  if (patch.name !== undefined) next.name = patch.name.trim() || basename(path)
  // Drop cleared overrides so the file stays tidy and "follow global" is explicit.
  for (const k of ['approvalPreset', 'sandbox', 'pinned'] as const) if (next[k] === undefined || next[k] === false) delete next[k]
  set({ prefs: await api.prefs.set({ workspaces: prefs.workspaces.map((w) => (w.path === path ? next : w)) }) })
  if (next.trust !== before.trust && get().connByCwd[path]) await reconnect(path)
}

// ---------------------------------------------------------------------------
// Agent → client traffic

function onRequest(e: Extract<AcpEvent, { type: 'request' }>) {
  const { connId, id, method, params } = e
  if (method === 'session/request_permission') {
    const s = get().sessions[params?.sessionId]
    if (!s) {
      api.acp.respond(connId, id, { outcome: { outcome: 'cancelled' } })
      return
    }
    const meta = params?._meta?.kiro || {}
    const perm: PendingPermission = {
      key: `${connId}:${id}`,
      connId,
      reqId: id,
      sessionId: s.id,
      toolCall: params.toolCall || {},
      options: Array.isArray(params.options) ? params.options : [],
      consent: meta.consent,
      mcpTool: meta.mcpTool
    }
    patchSession(s.id, (x) => attachPermission(x, perm))
    if (document.hidden) new Notification(t('Kiro needs approval'), { body: perm.toolCall.title || t('A tool call is waiting') })
    return
  }
  if (method === '_kiro/openExternalUrl') {
    const url = params?.url
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
      api.acp.respond(connId, id, null, { code: -32602, message: 'Only http(s) URLs can be opened' })
      return
    }
    set((st) => ({ urlRequests: [...st.urlRequests, { connId, reqId: id, url, reason: params?.reason || params?.title }] }))
    return
  }
  // We advertise no fs/terminal/elicitation capability; reject anything else
  // explicitly so the agent never waits on us.
  api.acp.respond(connId, id, null, { code: -32601, message: `Method not supported by Super Claude: ${method}` })
}

export function answerUrlRequest(r: { connId: string; reqId: number | string; url: string }, open: boolean) {
  if (open) {
    api.shell.openExternal(r.url)
    api.acp.respond(r.connId, r.reqId, {})
  } else {
    api.acp.respond(r.connId, r.reqId, null, { code: -32000, message: 'The user declined to open the URL' })
  }
  set((st) => ({ urlRequests: st.urlRequests.filter((x) => !(x.connId === r.connId && x.reqId === r.reqId)) }))
}

const TOAST_METHODS: Record<string, string> = {
  '_kiro/error/rate_limit': tk('Rate limited by the model provider. Kiro will retry.'),
  '_kiro/customAgent/not_found': tk('The selected custom agent was not found.'),
  '_kiro/customAgent/config_error': tk('A custom agent configuration has errors.'),
  '_kiro/mcp/governance_disabled': tk('MCP has been disabled by your administrator.')
}

function onNotification(e: Extract<AcpEvent, { type: 'notification' }>) {
  const { connId, method, params } = e
  if (method === 'session/update') {
    const sid = params?.sessionId
    const held = sid && replay.get(sid)
    if (held) held.push(params.update)
    else if (sid && get().sessions[sid]) patchSession(sid, (x) => applyUpdate(x, params.update))
    if (params?.update?.sessionUpdate === 'session_info_update' && params.update.title) {
      const conn = get().conns[connId]
      if (conn)
        set((st) => {
          const l = st.lists[conn.cwd]
          if (!l) return {}
          return {
            lists: {
              ...st.lists,
              [conn.cwd]: { ...l, items: l.items.map((i) => (i.sessionId === sid ? { ...i, title: params.update.title } : i)) }
            }
          }
        })
    }
    return
  }
  patchConn(connId, (c) => ({ events: [...c.events.slice(-199), { t: Date.now(), method, params }] }))
  if (method === '_kiro/mcp/status') patchConn(connId, { mcp: params })
  else if (method === '_kiro/tools/didChange') patchConn(connId, { tools: params })
  if (TOAST_METHODS[method]) {
    const detail = params?.message || params?.reason || params?.name
    toast(detail ? `${t(TOAST_METHODS[method])} ${detail}` : t(TOAST_METHODS[method]), 'warning')
  }
}

let started = false
export function startEventLoop() {
  if (started) return
  started = true
  api.acp.onEvent((e) => {
    switch (e.type) {
      case 'notification':
        onNotification(e)
        break
      case 'request':
        onRequest(e)
        break
      case 'stderr':
        patchConn(e.connId, (c) => ({ stderr: (c.stderr + e.text).slice(-64_000) }))
        break
      case 'exit': {
        const c = get().conns[e.connId]
        patchConn(e.connId, { status: c?.status === 'auth' ? 'auth' : 'closed', error: `kiro-cli acp exited (${e.code ?? e.signal})` })
        for (const s of Object.values(get().sessions)) {
          if (s.connId !== e.connId) continue
          if (replay.has(s.id)) finishLoad(s.id)
          patchSession(s.id, (x) =>
            x.running || x.loading ? addNotice({ ...x, running: false, loading: false }, 'error', t('The kiro-cli process exited during this turn.')) : x
          )
        }
        break
      }
    }
  })
}
