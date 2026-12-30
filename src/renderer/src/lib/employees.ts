// Digital employees in a window: the event subscription, the actions and how
// the engine's state reads. The engine runs in the main process; this only
// mirrors it.

import { displayStatus, type ChatEntry, type ConfirmOptions, type CreateInput, type Employee, type EmployeeEvent, type WatchProblem } from '../../../shared/employee'
import type { RpcResult } from '../../../shared/ipc'
import { api } from './api'
import { t, tk, type Lang, type TFn } from './i18n'
import { addTurnEnd, applyUpdate, newSession } from './session'
import { markSeen } from './smooth'
import { get, set, toast } from './store'
import type { SessionState } from './types'

// ---------------------------------------------------------------------------
// State

/** Newest first. */
function upsert(list: Employee[], e: Employee): Employee[] {
  return [...list.filter((x) => x.id !== e.id), e].sort((a, b) => b.createdAt - a.createdAt)
}

/** For a reply that may be older than an event that arrived first. */
function newest(list: Employee[], e: Employee): Employee[] {
  const have = list.find((x) => x.id === e.id)
  return have && have.updatedAt >= e.updatedAt ? list : upsert(list, e)
}

// Each work log gets its own range of item ids, so its animation state cannot
// collide with that of a chat session.
let builds = 0

function newWork(e: Employee, loading = false): SessionState {
  return newSession(e.workerSessionId ?? e.id, 'employee', e.cwd, { loading, seq: ++builds * 1_000_000 })
}

function addUpdates(s: SessionState, updates: unknown[]): SessionState {
  for (const u of updates as any[]) {
    // The engine marks where each worker turn ended.
    s = u?.sessionUpdate === 'sc_turn_end' ? { ...addTurnEnd(s, u.stopReason, u.elapsedMs), lastTurn: undefined } : applyUpdate(s, u)
  }
  return s
}

function without<T>(map: Record<string, T>, key: string): Record<string, T> {
  const { [key]: _, ...rest } = map
  return rest
}

function onEvent(ev: EmployeeEvent) {
  switch (ev.type) {
    case 'state':
      return set((s) => ({ employees: upsert(s.employees, ev.employee) }))
    case 'chat':
      return set((s) => {
        const chat = s.employeeChats[ev.id]
        // Not opened here: it arrives whole when it is.
        if (!chat) return {}
        const at = chat.findIndex((x) => x.id === ev.entry.id)
        const next = at < 0 ? [...chat, ev.entry] : chat.map((x, i) => (i === at ? ev.entry : x))
        return { employeeChats: { ...s.employeeChats, [ev.id]: next } }
      })
    case 'chat-reset':
      return set((s) => ({ employeeChats: { ...s.employeeChats, [ev.id]: ev.entries } }))
    case 'worker':
      return set((s) => {
        const work = s.employeeWork[ev.id]
        const e = s.employees.find((x) => x.id === ev.id)
        if (!work || !e) return {}
        const next = addUpdates(ev.reset ? newWork(e) : work, ev.updates)
        // History is not new: no entrance animation for it.
        if (ev.reset) markSeen(next.items.map((i) => i.id))
        return { employeeWork: { ...s.employeeWork, [ev.id]: next } }
      })
    case 'removed':
      return set((s) => ({
        employees: s.employees.filter((x) => x.id !== ev.id),
        employeeId: s.employeeId === ev.id ? null : s.employeeId,
        employeeChats: without(s.employeeChats, ev.id),
        employeeWork: without(s.employeeWork, ev.id)
      }))
  }
}

/** Shows a failed action as a toast. */
async function call<T>(reply: Promise<RpcResult<T>>): Promise<RpcResult<T>> {
  const r = await reply
  if (!r.ok) toast(t(r.error.message), 'error')
  return r
}

let started = false
export function startEmployees() {
  if (started) return
  started = true
  api.employee.onEvent(onEvent)
  void call(api.employee.list()).then((r) => {
    if (r.ok) set((s) => ({ employees: r.result.reduce(newest, s.employees), employeesLoaded: true }))
  })
}

// ---------------------------------------------------------------------------
// Actions

// Names each hire, for cancelling it.
let hires = 0

/** Aborting `signal` cancels the hire. */
export async function createEmployee(cwd: string, task: string, source?: CreateInput['source'], signal?: AbortSignal): Promise<boolean> {
  const token = String(++hires)
  const cancel = () => void call(api.employee.cancelCreate(token))
  signal?.addEventListener('abort', cancel)
  const r = await api.employee.create({ cwd, task, source }, token)
  signal?.removeEventListener('abort', cancel)
  if (signal?.aborted) {
    // Hired before the cancel got there: take it back.
    if (r.ok) void call(api.employee.remove(r.result.id))
    return false
  }
  if (r.ok) set((s) => ({ employees: newest(s.employees, r.result), employeeId: r.result.id }))
  else toast(createError(r.error.message), 'error')
  return r.ok
}

/** The engine's error for a failed copy ends with kiro-cli's own words. */
function createError(message: string): string {
  const copy = 'Could not copy the session: '
  return message.startsWith(copy) ? t('Could not copy the session: {error}', { error: message.slice(copy.length) }) : t(message)
}

export async function sendToEmployee(id: string, text: string): Promise<boolean> {
  return (await call(api.employee.send(id, text))).ok
}

export async function confirmCard(id: string, options: ConfirmOptions): Promise<boolean> {
  return (await call(api.employee.confirm(id, options))).ok
}

export function pauseEmployee(id: string) {
  void call(api.employee.pause(id))
}

export function resumeEmployee(id: string) {
  void call(api.employee.resume(id))
}

export function stopEmployee(e: Employee) {
  if (confirm(t('Stop "{name}"? It will not wake again. Its sessions are kept.', { name: e.name }))) void call(api.employee.stop(e.id))
}

/** Stops the reply in its side chat; the task carries on. */
export function stopReply(id: string) {
  void call(api.employee.stopReply(id))
}

export function removeEmployee(e: Employee) {
  if (confirm(t('Delete "{name}"? Its task card and history are removed. The kiro-cli sessions are kept.', { name: e.name }))) {
    void call(api.employee.remove(e.id))
  }
}

export function openSmallWindow(id: string) {
  void call(api.employee.openWindow(id))
}

export function openEmployee(id: string) {
  set({ view: 'employees', employeeId: id })
}

export function loadChat(id: string) {
  void call(api.employee.chat(id))
}

/** The worker session, built from its updates; the reply replaces it. */
export async function loadWork(e: Employee) {
  if (!get().employeeWork[e.id]) set((s) => ({ employeeWork: { ...s.employeeWork, [e.id]: newWork(e, true) } }))
  const r = await call(api.employee.transcript(e.id))
  if (!r.ok) set((s) => (s.employeeWork[e.id] ? { employeeWork: { ...s.employeeWork, [e.id]: { ...s.employeeWork[e.id], loading: false } } } : {}))
}

/** Stops the live updates of a work session no longer shown, and drops it. */
export function unwatchWork(id: string) {
  void call(api.employee.unwatch(id))
  set((s) => ({ employeeWork: without(s.employeeWork, id) }))
}

// ---------------------------------------------------------------------------
// Reading the state

/** The employee a kiro-cli session belongs to. */
export function employeeOfSession(sessionId: string): Employee | undefined {
  return get().employees.find((e) => e.frontSessionId === sessionId || e.workerSessionId === sessionId)
}

/** Sessions of employees, which the chat lists leave out. */
export function employeeSessions(list: Employee[]): Set<string> {
  return new Set(list.flatMap((e) => [e.frontSessionId ?? '', e.workerSessionId ?? '']).filter(Boolean))
}

/** Waiting for an answer, a confirmation or a resume. */
export function needsUser(e: Employee): boolean {
  return !!e.proposal || (e.phase === 'intake' && !e.replying) || (e.phase === 'paused' && e.pauseReason !== 'user')
}

export type Tone = '' | 'ok' | 'warn' | 'err' | 'accent'

export function statusOf(e: Employee): { label: string; tone: Tone } {
  const s = displayStatus(e)
  switch (s) {
    case 'intake':
      return e.proposal ? { label: tk('To confirm'), tone: 'warn' } : { label: tk('Setting up'), tone: '' }
    case 'working':
      return { label: tk('Working'), tone: 'accent' }
    case 'pausing':
      return { label: tk('Pausing'), tone: '' }
    case 'watching':
      return { label: tk('Watching'), tone: 'ok' }
    case 'queued':
      return { label: tk('Queued'), tone: '' }
    case 'needs-you':
      return { label: tk('Needs you'), tone: 'warn' }
    case 'paused':
      if (e.pauseReason === 'errors') return { label: tk('Paused: errors'), tone: 'err' }
      return { label: tk('Paused'), tone: e.pauseReason === 'user' ? '' : 'warn' }
    case 'done':
      return { label: tk('Finished'), tone: '' }
    case 'stopped':
      return { label: tk('Stopped'), tone: '' }
  }
}

export function everyText(seconds: number, t: TFn): string {
  if (seconds % 86400 === 0) return t('every {n} d', { n: seconds / 86400 })
  if (seconds % 3600 === 0) return t('every {n} h', { n: seconds / 3600 })
  if (seconds % 60 === 0) return t('every {n} min', { n: seconds / 60 })
  return t('every {n} s', { n: seconds })
}

/** A time today, with the date on other days. */
export function clockText(at: number, lang: Lang): string {
  const d = new Date(at)
  const locale = lang === 'zh' ? 'zh-CN' : 'en-US'
  const time = d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString(locale, { month: 'numeric', day: 'numeric' })} ${time}`
}

const REASONS: Record<string, string> = {
  'scheduled check': tk('Scheduled check'),
  'task started': tk('Task started'),
  'new instructions': tk('New instructions'),
  resumed: tk('Resumed'),
  'continuing the task': tk('Continuing the task'),
  'files changed': tk('Files changed'),
  'the task card changed after finish_task: check its end condition': tk('Checking the end condition of the new task card')
}

const CHANGES: Record<string, string> = { added: tk('added {file}'), modified: tk('modified {file}'), removed: tk('removed {file}') }

/** Translates the engine's wake reasons; script output is shown as it is. */
export function reasonText(reason: string, t: TFn): string {
  return reason
    .split('; ')
    .map((part) => {
      if (REASONS[part]) return t(REASONS[part])
      const files = /^files changed: (.*)$/.exec(part)?.[1]
      if (files === undefined) return part
      const list = files.split(', ').map((item) => {
        const change = /^(added|modified|removed) (.*)$/.exec(item)
        if (change) return t(CHANGES[change[1]], { file: change[2] })
        const more = /^and (\d+) more$/.exec(item)
        return more ? t('and {n} more', { n: more[1] }) : item
      })
      return t('Files changed: {list}', { list: list.join(t(', ')) })
    })
    .join('; ')
}

// The engine's fixed words in system lines.
const CODES: Record<string, string> = {
  'daily-wake-limit': tk('Today’s wake limit is used up. Resume to allow more.'),
  'daily-credit-limit': tk('Today’s credit limit is used up. Resume to allow more.'),
  'continuation-limit': tk('Still not finished after many rounds. Resume to keep going.'),
  'cut-off': tk('This round hit a kiro-cli limit before it was done. The next round carries on.'),
  refusal: tk('The model declined this request.'),
  untrusted: tk('The workspace is untrusted.'),
  'not-running': tk('The task is finished or stopped. Ask for a new task card to start more work.'),
  'resume-needs-button': tk('Going past a daily limit takes you: press Resume, or apply a new task card.')
}

/** Other text comes from the agent, or is an error shown as it is. */
export function engineText(text: string, t: TFn): string {
  return CODES[text] ? t(CODES[text]) : text
}

const WATCH_PROBLEMS: Record<WatchProblem['problem'], string> = {
  missing: tk('{path} does not exist, so nothing there is watched for now.'),
  unreadable: tk('{path} cannot be read, so changes there are not seen.'),
  'too-large': tk('{path} has too many files: changes past 20000 are not seen.'),
  'no-folder': tk('The project folder {path} does not exist, so the task waits. If it was renamed or moved, choose its new location in Project settings.')
}

export function watchText(p: WatchProblem, t: TFn): string {
  return t(WATCH_PROBLEMS[p.problem], { path: p.path })
}

/** A 'watch' system line's text, '<problem>:<path>'. */
export function watchLine(text: string, t: TFn): string {
  const colon = text.indexOf(':')
  return watchText({ problem: text.slice(0, colon) as WatchProblem['problem'], path: text.slice(colon + 1) }, t)
}

export type SystemEntry = Extract<ChatEntry, { role: 'system' }>
