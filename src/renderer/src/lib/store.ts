import { create } from 'zustand'
import type { CliInfo, Prefs } from '../../../shared/ipc'
import type { SessionState } from './types'
import type { UsageSnapshot } from './usage'

export interface ConnInfo {
  id: string
  cwd: string
  trust: 'trusted' | 'untrusted'
  status: 'connecting' | 'ready' | 'auth' | 'error' | 'closed'
  init?: any
  error?: string
  stderr: string
  extMethods: string[]
  mcp?: any
  tools?: any
  events: { t: number; method: string; params: any }[]
}

export interface SessionSummary {
  sessionId: string
  cwd: string
  title?: string | null
  updatedAt?: string | null
  _meta?: any
}

export interface Toast {
  id: number
  level: 'info' | 'warning' | 'error'
  text: string
}

export interface UrlRequest {
  connId: string
  reqId: number | string
  url: string
  reason?: string
}

export interface UsageState {
  data: UsageSnapshot | null
  loading: boolean
  error?: string
  fetchedAt?: number
}

export type View = 'chat' | 'settings' | 'terminal'
export type Inspector = null | 'context' | 'mcp' | 'tools' | 'usage' | 'hooks' | 'console' | 'log' | 'stderr' | 'help' | 'rewind'

interface State {
  prefs: Prefs | null
  cli: CliInfo | null
  conns: Record<string, ConnInfo>
  connByCwd: Record<string, string>
  sessions: Record<string, SessionState>
  lists: Record<string, { loading: boolean; items: SessionSummary[]; error?: string }>
  activeCwd: string | null
  activeSessionId: string | null
  view: View
  settingsTab: string
  inspector: Inspector
  sidebar: boolean
  palette: boolean
  toasts: Toast[]
  urlRequests: UrlRequest[]
  terminalRequest: { args: string[]; cwd: string; title: string; nonce: number } | null
  usage: UsageState
}

export const useStore = create<State>(() => ({
  prefs: null,
  cli: null,
  conns: {},
  connByCwd: {},
  sessions: {},
  lists: {},
  activeCwd: null,
  activeSessionId: null,
  view: 'chat',
  settingsTab: 'general',
  inspector: null,
  sidebar: true,
  palette: false,
  toasts: [],
  urlRequests: [],
  terminalRequest: null,
  usage: { data: null, loading: false }
}))

export const get = useStore.getState
export const set = useStore.setState

export function patchSession(id: string, fn: (s: SessionState) => SessionState) {
  set((st) => {
    const s = st.sessions[id]
    if (!s) return {}
    const next = fn(s)
    return next === s ? {} : { sessions: { ...st.sessions, [id]: next } }
  })
}

export function patchConn(id: string, patch: Partial<ConnInfo> | ((c: ConnInfo) => Partial<ConnInfo>)) {
  set((st) => {
    const c = st.conns[id]
    if (!c) return {}
    const p = typeof patch === 'function' ? patch(c) : patch
    return { conns: { ...st.conns, [id]: { ...c, ...p } } }
  })
}

let toastSeq = 0
export function toast(text: string, level: Toast['level'] = 'info') {
  const id = ++toastSeq
  set((st) => ({ toasts: [...st.toasts.slice(-4), { id, level, text }] }))
  setTimeout(() => set((st) => ({ toasts: st.toasts.filter((t) => t.id !== id) })), level === 'error' ? 8000 : 4000)
}

export function activeSession(): SessionState | null {
  const st = get()
  return st.activeSessionId ? st.sessions[st.activeSessionId] ?? null : null
}

export function openTerminal(args: string[], cwd: string, title: string) {
  set({ view: 'terminal', terminalRequest: { args, cwd, title, nonce: Date.now() } })
}
