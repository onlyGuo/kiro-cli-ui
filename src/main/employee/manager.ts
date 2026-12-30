// The digital employee engine. Each employee has a worker session that does the
// task whenever it is woken, and a separate front session for intake and the
// side chat, so answers never wait for the worker. The scheduler is local and
// calls no model while idle. It runs in the main process without the window,
// and has no Electron imports: everything it uses is passed in.

import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { MCP_SERVER_NAME, validateProposal } from '../../shared/employee.ts'
import type { ChatEntry, ConfirmOptions, CreateInput, Employee, EmployeeEvent, Instruction, PauseReason, SourceSession, SystemCode, TaskCard, Wake, WatchProblem } from '../../shared/employee.ts'
import type { ConnectOptions, McpServerSpec, Prefs } from '../../shared/ipc.ts'
import { extraFolders } from '../../shared/workspace.ts'
import { AgentClient, AgentError, choosePermission, isSessionGone, realPath } from './agent.ts'
import type { Role, SpawnAgent } from './agent.ts'
import { frontIntro, frontSteering, movedNote, revisionNote, statusBlock, userMessage, wakePrompt, workerSteering } from './prompts.ts'
import { changeLines, dayKey, describeChanges, diffSnapshots, filterDiff, isEmptyDiff, mentionsFolder, pathLabel, resolvePath, runCheckScript, splitDiff, takeSnapshot } from './triggers.ts'
import type { Snapshot, SnapshotDiff } from './triggers.ts'

export interface Timing {
  tickMs: number
  minSeconds: number
  settleMs: number
  continueDelayMs: number
  retryMs: number
  frontIdleMs: number
  maxContinuations: number
  maxFailures: number
  /** How long a stopped reply, or a cancelled copy, has to end before its process is closed. */
  cancelGraceMs: number
  /** How long copying a chat session for a new employee may take. */
  copyTimeoutMs: number
}

const DEFAULT_TIMING: Timing = {
  tickMs: 1000,
  minSeconds: 60,
  settleMs: 5000,
  continueDelayMs: 5000,
  retryMs: 30_000,
  frontIdleMs: 600_000,
  maxContinuations: 10,
  maxFailures: 3,
  cancelGraceMs: 5000,
  copyTimeoutMs: 60_000
}

export interface EmployeeNotice {
  id: string
  /** 'folder': the project folder does not exist; 'watch' and 'folder' text is '<problem>:<path>'. */
  kind: 'finished' | 'question' | 'limit' | 'error' | 'report' | 'signin' | 'watch' | 'folder'
  name: string
  text: string
}

export interface ManagerDeps {
  /** Each employee is kept in <dir>/<id>. */
  dir: string
  spawnAgent: SpawnAgent
  /** The app's employee MCP server, started with this environment. */
  mcpServer(env: Record<string, string>): McpServerSpec
  computerServer(): McpServerSpec | null
  prefs(): Prefs
  notify(notice: EmployeeNotice): void
  emit(event: EmployeeEvent): void
  keepAwake?(on: boolean): void
  timing?: Partial<Timing>
  now?: () => number
  /** Most worker session updates kept per employee. */
  logCap?: number
  /** Most changed files one wake prompt names; the rest come in later rounds. */
  listCap?: number
}

export type EmployeeManager = ReturnType<typeof createEmployeeManager>

/** Kept with the record but not shown in the UI. */
interface Internal {
  task: string
  /** The front session has been told about the task. */
  introduced: boolean
  /** Worker session that got the rules in a prompt. */
  briefed?: string
  /** Wake reasons waiting for a run, and those taken by the running one. */
  pending: string[]
  taken: string[]
  /**
   * Changed files under paths a revised card stopped watching ('added
   * inbox/a.txt'), kept until a round that was given them is done.
   */
  dropped: string[]
  /** Instructions in the prompt of the running turn. */
  sent: string[]
  /** The last run was cut off (by a pause, or 'limit': a kiro-cli turn limit); the next one says to continue. */
  interrupted: boolean | 'limit'
  /** The user did something: run without waiting. */
  urgent: boolean
  failures: number
  scriptFailures: number
  continuations: number
  continueAt?: number
  notBefore?: number
  lastRunEnd?: number
  lastText: string
  /** What the user was told needs a sign-in. */
  signIns: string[]
  /** Watch problems the user was told about under this card. */
  watchTold: string[]
  /** Missing extra folders of the project the user was told about. */
  leftOut: string[]
  /**
   * The main folder each session knows, after the project moved away from it:
   * its next prompt says so, until one gets through.
   */
  movedFront?: string
  movedWorker?: string
}

interface Run {
  /** The card the run's session and prompt were set up with. */
  card: TaskCard
  /** The folder they were set up in, which the paths of its tool calls are in. */
  cwd: string
  /** The session has the computer server. */
  computer: boolean
  wake: Wake
  started: number
  reasons: string[]
  shownReasons: string[]
  interrupted: Internal['interrupted']
  continuation: boolean
  /** Watched files at the start of a run woken by changes, the changes it was given, and the paths left for later. */
  snapshot?: Snapshot
  changes?: SnapshotDiff
  held?: Set<string>
  /** How many of Internal.dropped it was given, from the front. */
  dropped: number
  prompted: boolean
  cancel?: 'pause' | 'stop' | 'restart'
  cancelSent: boolean
  sent: Set<string>
  steered: Set<string>
  injected: Set<string>
  tools: Map<string, { kind?: string; title?: string; status: string; paths: string[] }>
  textBreak: boolean
  note?: string
  finish?: string
  question?: string
  killTimer?: NodeJS.Timeout
}

interface Front {
  client: AgentClient | null
  /** Trust and extra folders the process was started with. */
  trust?: ConnectOptions['trust']
  folders?: string
  closing: Promise<unknown>
  /** User messages to send; null introduces the task. */
  queue: (string | null)[]
  busy: boolean
  /** session/prompt is out, so session/cancel has a turn to end. */
  prompted: boolean
  /** The reply was stopped. */
  stopped: boolean
  killTimer?: NodeJS.Timeout
  loading: boolean
  /** Messages session/load replayed: none means the history is gone. */
  replayed: number
  entry?: Extract<ChatEntry, { role: 'employee' }>
  text: string
  textBreak: boolean
  idle?: NodeJS.Timeout
}

interface Worker {
  client: AgentClient | null
  /** Process replaying history for transcript(). */
  loader?: AgentClient
  closing: Promise<unknown>
  loading: boolean
  replay: unknown[]
  /** The history being loaded has a prompt in it. */
  replayedPrompt: boolean
  log: unknown[]
  replaying?: Promise<void>
}

interface Rec {
  e: Employee
  chat: ChatEntry[]
  internal: Internal
  /** Watched files as of the last handled change. */
  baseline: Snapshot
  front: Front
  worker: Worker
  run: Run | null
  /** A round that ended while the main folder was missing, until folderBack applies it to the files. */
  unread?: { run: Run; done: boolean }
  checking?: AbortController
  /** Set while a check script runs. */
  script?: AbortSignal
  removed: boolean
}

const CHAT_CAP = 300
const WAKE_CAP = 100
const PROGRESS_CAP = 50
const LOG_CAP = 20_000
const LIST_CAP = 500
const FILES_CHANGED = 'files changed'
/** Wake reason after a finish_task that did not count for a revised card. */
const FINISH_RECHECK = 'the task card changed after finish_task: check its end condition'
const PHASES = ['intake', 'active', 'paused', 'done', 'stopped']
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const NO_FORK = 'This kiro-cli cannot copy sessions, so a digital employee cannot continue from one'
const COPY_TIMEOUT = 'Copying the session took too long'

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))
const round = (n: number) => Math.round(n * 10_000) / 10_000
const cancelled = { outcome: { outcome: 'cancelled' as const } }
const atLimit = (e: Employee) => e.phase === 'paused' && (e.pauseReason === 'daily-wake-limit' || e.pauseReason === 'daily-credit-limit')

/** Whether the card's files trigger covers the file. */
function watches(card: TaskCard, file: string, cwd: string): boolean {
  if (card.trigger?.type !== 'files') return false
  return card.trigger.paths.some((p) => {
    const root = resolvePath(cwd, p)
    return file === root || file.startsWith(join(root, sep))
  })
}

/** Maps a file the card watched with the main folder at `from` to where it is watched with it at `to`. */
function relocator(card: TaskCard | undefined, from: string, to: string): (file: string) => string {
  const paths = card?.trigger?.type === 'files' ? card.trigger.paths : []
  // Absolute and ~ paths mean the same files after the move.
  const roots = paths.map((p) => [resolvePath(from, p), resolvePath(to, p)]).filter(([was, is]) => was !== is)
  return (file) => {
    const root = roots.find(([was]) => file === was || file.startsWith(join(was, sep)))
    return root ? join(root[1], relative(root[0], file)) : file
  }
}

function rekey(snapshot: Snapshot, move: (file: string) => string): Snapshot {
  return Object.fromEntries(Object.entries(snapshot).map(([file, stat]) => [move(file), stat]))
}

/** Moves the paths a run holds along with the project's folder. */
function moveRun(run: Run, move: (file: string) => string) {
  run.snapshot &&= rekey(run.snapshot, move)
  if (run.changes) run.changes = { added: run.changes.added.map(move), modified: run.changes.modified.map(move), removed: run.changes.removed.map(move) }
  run.held &&= new Set([...run.held].map(move))
}

/**
 * The baseline of a files watch whose project switched to another folder, the old
 * one still being there. It starts from what the new folder holds (`current`), as
 * when a card is confirmed: nothing in it is news, and nothing left behind counts
 * as removed. A change the old folder had not handed over (`unhandled`) stays one
 * where the new folder shows it too, as a copy does. `handled` is the old baseline
 * under the new paths.
 */
function switchedBaseline(handled: Snapshot, current: Snapshot, unhandled: SnapshotDiff, move: (file: string) => string): Snapshot {
  const next = { ...current }
  for (const file of unhandled.added.map(move)) delete next[file]
  for (const file of unhandled.modified.map(move)) if (file in next) next[file] = handled[file]
  for (const file of unhandled.removed.map(move)) if (!(file in next)) next[file] = handled[file]
  return next
}

function safe(fn: () => void) {
  try {
    fn()
  } catch (err) {
    console.warn('digital employee:', err)
  }
}

function isDirectory(p: string): boolean {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

function writeJson(file: string, value: unknown) {
  writeFileSync(`${file}.tmp`, JSON.stringify(value))
  renameSync(`${file}.tmp`, file)
}

function checkSource(input: NonNullable<CreateInput['source']>): SourceSession {
  const { sessionId, title = '' } = input
  if (typeof sessionId !== 'string' || !sessionId || typeof title !== 'string') throw new Error('Invalid session to continue from')
  return { sessionId, title: title.replace(/\s+/g, ' ').trim().slice(0, 200) }
}

/** Why session/fork, or getting to it, failed. */
function copyError(err: unknown): Error {
  const data = err instanceof AgentError ? (err.data as any) : undefined
  const details = String((typeof data === 'string' ? data : data?.details) ?? '')
  if (details.includes('No effective messages to fork from')) return new Error('That session has no messages to inherit yet')
  if (/Parent session .* not found/.test(details)) return new Error('That session no longer exists')
  return new Error(`Could not copy the session: ${details || message(err)}`)
}

function turnCredits(kiro: any): number {
  let sum = 0
  for (const s of Array.isArray(kiro?.promptTurnSummaries) ? kiro.promptTurnSummaries : []) {
    const credit = s?.unit === undefined || s.unit === 'credit'
    const n = credit && typeof s?.usage === 'number' ? s.usage : s?.credits
    if (typeof n === 'number' && n > 0 && Number.isFinite(n)) sum += n
  }
  return sum
}

interface SessionHooks {
  loading(on: boolean, ok?: boolean): void
  created(sessionId: string): void
}

/**
 * session/load when there is a session, else session/new. kiro-cli 3.13 loads a
 * deleted session as an empty one instead of failing, so callers also check
 * that the history came back.
 */
async function openSession(client: AgentClient, sessionId: string | undefined, params: object, hooks: SessionHooks) {
  if (sessionId) {
    hooks.loading(true)
    try {
      const result = await client.request('session/load', { sessionId, ...params }, (r) => hooks.loading(false, r.ok))
      return { sessionId, fresh: false, result }
    } catch (err) {
      if (!isSessionGone(err)) throw err
    }
  }
  const result = await client.request('session/new', params, (r) => {
    if (r.ok) hooks.created((r.result as any).sessionId)
  })
  return { sessionId: result.sessionId as string, fresh: true, result }
}

export function createEmployeeManager(deps: ManagerDeps) {
  const timing: Timing = { ...DEFAULT_TIMING, ...deps.timing }
  const now = deps.now ?? Date.now
  const logCap = deps.logCap ?? LOG_CAP
  const listCap = deps.listCap ?? LIST_CAP
  const records = new Map<string, Rec>()
  /** Processes copying a chat session for a new employee. */
  const copying = new Set<AgentClient>()
  let ticker: NodeJS.Timeout | undefined
  let stopped = false
  let awake = false

  // ---- Records ----------------------------------------------------------------

  const alive = (rec: Rec) => !stopped && !rec.removed
  const dirOf = (rec: Rec) => join(deps.dir, rec.e.id)

  function blankEmployee(): Employee {
    return {
      id: '',
      cwd: '',
      name: '',
      createdAt: now(),
      updatedAt: now(),
      phase: 'intake',
      proposalRev: 0,
      replying: false,
      inbox: [],
      progress: [],
      wakes: [],
      today: { day: dayKey(now()), wakes: 0, credits: 0 },
      totalCredits: 0
    }
  }

  function blankInternal(): Internal {
    return {
      task: '',
      introduced: false,
      pending: [],
      taken: [],
      dropped: [],
      sent: [],
      interrupted: false,
      urgent: false,
      failures: 0,
      scriptFailures: 0,
      continuations: 0,
      lastText: '',
      signIns: [],
      watchTold: [],
      leftOut: []
    }
  }

  function newRec(e: Employee, chat: ChatEntry[], internal: Internal, baseline: Snapshot): Rec {
    return {
      e,
      chat,
      internal,
      baseline,
      front: { client: null, closing: Promise.resolve(), queue: [], busy: false, prompted: false, stopped: false, loading: false, replayed: 0, text: '', textBreak: false },
      worker: { client: null, closing: Promise.resolve(), loading: false, replay: [], replayedPrompt: false, log: [] },
      run: null,
      removed: false
    }
  }

  function save(rec: Rec) {
    if (rec.removed) return
    safe(() => {
      mkdirSync(dirOf(rec), { recursive: true })
      writeJson(join(dirOf(rec), 'employee.json'), { version: 1, employee: rec.e, chat: rec.chat, internal: rec.internal })
    })
  }

  function saveBaseline(rec: Rec) {
    safe(() => {
      mkdirSync(dirOf(rec), { recursive: true })
      writeJson(join(dirOf(rec), 'baseline.json'), rec.baseline)
    })
  }

  function load(id: string): Rec | undefined {
    const dir = join(deps.dir, id)
    try {
      const raw = JSON.parse(readFileSync(join(dir, 'employee.json'), 'utf8'))
      const e = raw?.employee
      if (e?.id !== id || typeof e.cwd !== 'string' || !PHASES.includes(e.phase) || !Array.isArray(raw.chat)) {
        throw new Error('not an employee record')
      }
      let baseline: Snapshot = {}
      try {
        baseline = JSON.parse(readFileSync(join(dir, 'baseline.json'), 'utf8'))
      } catch {
        // Not a files trigger, or never saved.
      }
      const rec = newRec({ ...blankEmployee(), ...e }, raw.chat, { ...blankInternal(), ...raw.internal }, baseline)
      rec.e.replying = false
      delete rec.e.waitingForComputer
      for (const c of rec.chat) if (c.role === 'employee') c.streaming = false
      return rec
    } catch (err) {
      console.warn(`digital employee ${id}: skipped, ${message(err)}`)
    }
  }

  function publish(rec: Rec) {
    if (alive(rec)) safe(() => deps.emit({ type: 'state', employee: structuredClone(rec.e) }))
  }

  function changed(rec: Rec) {
    if (!alive(rec)) return
    rec.e.updatedAt = now()
    save(rec)
    publish(rec)
  }

  function get(id: string): Rec {
    const rec = records.get(id)
    if (!rec) throw new Error('Unknown digital employee')
    return rec
  }

  // ---- Chat, notifications, counters -------------------------------------------

  function showEntry(rec: Rec, entry: ChatEntry) {
    safe(() => deps.emit({ type: 'chat', id: rec.e.id, entry: { ...entry } }))
  }

  function addEntry(rec: Rec, entry: ChatEntry) {
    rec.chat.push(entry)
    if (rec.chat.length > CHAT_CAP) rec.chat.splice(0, rec.chat.length - CHAT_CAP)
    showEntry(rec, entry)
  }

  function say(rec: Rec, code: SystemCode, text?: string) {
    addEntry(rec, { id: randomUUID(), at: now(), role: 'system', code, ...(text === undefined ? {} : { text }) })
  }

  function notify(rec: Rec, kind: EmployeeNotice['kind'], text: string) {
    safe(() => deps.notify({ id: rec.e.id, kind, name: rec.e.name, text }))
  }

  /** Tells the user which servers need a sign-in, once for each. */
  function signInNeeded(rec: Rec, names: string[]) {
    if (!alive(rec)) return
    const fresh = names.filter((n) => !rec.internal.signIns.includes(n))
    if (!fresh.length) return
    rec.internal.signIns.push(...fresh)
    say(rec, 'signin', fresh.join(', '))
    notify(rec, 'signin', fresh.join(', '))
    changed(rec)
  }

  function openedUrl(rec: Rec, url: string, what?: string) {
    let host = url
    try {
      host = new URL(url).host
    } catch {
      // Keep what the agent sent.
    }
    signInNeeded(rec, [what || host])
  }

  /** kiro-cli reports servers it could not sign in to here, without asking to open a page. */
  function mcpStatus(rec: Rec, servers: unknown) {
    if (!alive(rec) || !Array.isArray(servers)) return
    // Signed in: a later expiry is news again.
    const connected = new Set(servers.filter((s) => s?.status === 'connected').map((s) => s.name))
    rec.internal.signIns = rec.internal.signIns.filter((n) => !connected.has(n))
    signInNeeded(rec, servers.filter((s) => s?.failedAuthorization === true && typeof s.name === 'string').map((s) => s.name))
  }

  function today(rec: Rec) {
    const day = dayKey(now())
    if (rec.e.today.day !== day) rec.e.today = { day, wakes: 0, credits: 0 }
    return rec.e.today
  }

  function addCredits(rec: Rec, credits: number, wake?: Wake) {
    if (!credits) return
    const t = today(rec)
    t.credits = round(t.credits + credits)
    rec.e.totalCredits = round(rec.e.totalCredits + credits)
    if (wake) wake.credits = round(wake.credits + credits)
  }

  function updateAwake() {
    const on = [...records.values()].some((r) => r.run)
    if (on === awake) return
    awake = on
    safe(() => deps.keepAwake?.(on))
  }

  // ---- Sessions ---------------------------------------------------------------

  const workspace = (cwd: string) => deps.prefs().workspaces.find((w) => resolve(w.path) === resolve(cwd))
  const untrusted = (cwd: string) => workspace(cwd)?.trust === 'untrusted'

  /** additionalDirectories of a session in the folder's project: its extra folders that exist, and no key without any. */
  function folderParams(cwd: string): { additionalDirectories?: string[] } {
    const ws = workspace(cwd)
    // kiro-cli takes a missing folder without a word, and refuses a relative one.
    const folders = ws ? extraFolders(ws).filter((f) => isAbsolute(f) && isDirectory(f)) : []
    return folders.length ? { additionalDirectories: folders } : {}
  }

  /**
   * folderParams for the employee's side chat or work session. A folder left out
   * gets a chat line, once for as long as the project has it.
   */
  function sessionFolders(rec: Rec) {
    const params = folderParams(rec.e.cwd)
    const ws = workspace(rec.e.cwd)
    const extras = ws ? extraFolders(ws) : []
    const told = rec.internal.leftOut.filter((f) => extras.includes(f))
    for (const f of extras) {
      if (params.additionalDirectories?.includes(f) || told.includes(f)) continue
      told.push(f)
      say(rec, 'left-out', f)
    }
    rec.internal.leftOut = told
    return params
  }

  function mcpServers(rec: Rec, role: Role, card?: TaskCard): McpServerSpec[] {
    const env: Record<string, string> = {
      SUPER_CLAUDE_EMPLOYEE_MCP: '1',
      SUPER_CLAUDE_EMPLOYEE_ROLE: role,
      SUPER_CLAUDE_EMPLOYEE_OUTBOX: join(dirOf(rec), `outbox-${role}`),
      SUPER_CLAUDE_EMPLOYEE_MIN_SECONDS: String(timing.minSeconds)
    }
    if (role === 'worker' && card && (card.mode === 'once' || card.endsWhen)) env.SUPER_CLAUDE_EMPLOYEE_CAN_FINISH = '1'
    const own = { ...deps.mcpServer(env), name: MCP_SERVER_NAME }
    const computer = card?.computerUse ? deps.computerServer() : null
    return computer ? [own, computer] : [own]
  }

  function sessionMeta(client: AgentClient, cwd: string, policyPreset: string[], name: string, content: string) {
    const kiro: Record<string, unknown> = { policyPreset, steering: [{ name, inclusion: 'always', content }] }
    const sandbox = workspace(cwd)?.sandbox ?? deps.prefs().sandbox ?? 'default'
    if (client.capabilities?._meta?.kiro?.sessionSandbox === true && sandbox !== 'default') kiro.localSandbox = sandbox === 'on'
    return { _meta: { kiro } }
  }

  /** Reads and handles the tool calls the MCP server recorded, in order. */
  function drain(rec: Rec, role: Role) {
    const dir = join(dirOf(rec), `outbox-${role}`)
    let names: string[]
    try {
      names = readdirSync(dir).filter((n) => n.endsWith('.json'))
    } catch {
      return
    }
    for (const n of names.sort()) {
      let call: any
      safe(() => (call = JSON.parse(readFileSync(join(dir, n), 'utf8'))))
      safe(() => rmSync(join(dir, n), { force: true }))
      if (!call?.args) continue
      if (role === 'front') frontCall(rec, call.tool, call.args)
      else workerCall(rec, call.tool, call.args)
    }
  }

  // ---- Front session: intake and side chat ---------------------------------------

  function pumpFront(rec: Rec) {
    const f = rec.front
    if (!alive(rec) || f.busy || !f.queue.length) return
    f.busy = true
    clearTimeout(f.idle)
    rec.e.replying = true
    changed(rec)
    frontTurn(rec)
      .catch((err) => {
        if (!alive(rec)) return
        closeFront(rec)
        // Stopping a reply can end it in an error, which is not news.
        if (!f.stopped) say(rec, 'error', message(err))
      })
      .finally(() => {
        clearTimeout(f.killTimer)
        if (!alive(rec)) return
        safe(() => drain(rec, 'front'))
        finishReply(rec)
        f.busy = f.prompted = f.stopped = false
        rec.e.replying = false
        changed(rec)
        if (f.queue.length) pumpFront(rec)
        else if (f.client) f.idle = setTimeout(() => closeFront(rec), timing.frontIdleMs)
      })
      .catch((err) => console.warn('digital employee:', err))
  }

  async function frontTurn(rec: Rec) {
    const { e, internal, front } = rec
    const texts = front.queue.splice(0).filter((t): t is string => t !== null)
    const { client, sessionId, fresh } = await frontSession(rec)
    if (!alive(rec)) return
    // Stopped while the session was opening: the model was not asked. The next
    // reply opens it again, and finds out again whether it has its history.
    if (front.stopped) return closeFront(rec)
    if (fresh) {
      internal.introduced = false
      // A new or emptied session never knew another folder.
      internal.movedFront = undefined
    }
    const parts: string[] = []
    if (!internal.introduced) parts.push(frontIntro(internal.task, e.cwd, !!(e.card || e.proposal), fresh ? undefined : e.source?.title))
    if (internal.movedFront !== undefined) parts.push(movedNote(internal.movedFront, e.cwd, !isDirectory(internal.movedFront)))
    if (internal.introduced || e.card || e.proposal) {
      today(rec)
      parts.push(statusBlock(e, internal.lastText))
    }
    if (texts.length) parts.push(userMessage(texts))
    front.prompted = true
    const cwd = e.cwd
    const r = await client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: parts.join('\n\n') }] })
    internal.introduced = true
    // The session knows this folder now; if the project moved meanwhile, the next prompt says so.
    internal.movedFront = cwd === e.cwd ? undefined : cwd
    if (r?.stopReason === 'refusal' && alive(rec)) say(rec, 'error', 'refusal')
  }

  async function frontSession(rec: Rec) {
    const { e, front } = rec
    const trustNow = (): ConnectOptions['trust'] => (untrusted(e.cwd) ? 'untrusted' : 'trusted')
    // A change of trust or of the extra folders restarts the process, as chats do.
    const current = front.client && !front.client.exited && front.trust === trustNow() && front.folders === JSON.stringify(folderParams(e.cwd))
    if (current) return { client: front.client!, sessionId: e.frontSessionId!, fresh: false }
    closeFront(rec)
    // kiro-cli leases a session to one process: let the old one exit first.
    await front.closing
    if (!alive(rec)) throw new Error('closed')
    front.trust = trustNow()
    const folders = sessionFolders(rec)
    front.folders = JSON.stringify(folders)
    const roots = [e.cwd, ...(folders.additionalDirectories ?? [])]
    const client: AgentClient = new AgentClient(
      deps.spawnAgent,
      { cwd: e.cwd, trust: front.trust },
      {
        update: (sessionId, u) => {
          if (front.client === client && alive(rec)) frontUpdate(rec, sessionId, u)
        },
        // Everything is approved, except that in an untrusted workspace the chat
        // only reads, in the folders its session has. Trust is checked on each
        // call: it can change mid-reply. Nothing more is approved for a stopped
        // reply.
        permission: (params) => (front.stopped ? cancelled : choosePermission(params, untrusted(e.cwd) ? roots : undefined)),
        openUrl: (url, what) => openedUrl(rec, url, what),
        notification: (method, params) => {
          if (front.client === client && method === '_kiro/mcp/status') mcpStatus(rec, params?.servers)
        }
      }
    )
    front.client = client
    await client.initialize()
    const meta = sessionMeta(client, e.cwd, ['read-workspace', 'read-only-shell'], 'digital-employee-front', frontSteering(timing.minSeconds))
    front.replayed = 0
    const session = await openSession(client, e.frontSessionId, { cwd: e.cwd, ...folders, mcpServers: mcpServers(rec, 'front'), ...meta }, {
      // Replayed history must not reach the chat again.
      loading: (on) => (front.loading = on),
      created: (id) => (e.frontSessionId = id)
    })
    save(rec)
    return { client, sessionId: session.sessionId, fresh: session.fresh || !front.replayed }
  }

  function frontUpdate(rec: Rec, sessionId: string, u: any) {
    const f = rec.front
    if (f.loading && (u.sessionUpdate === 'user_message_chunk' || u.sessionUpdate === 'agent_message_chunk')) f.replayed++
    if (f.loading || u._meta?.kiro?.replay || sessionId !== rec.e.frontSessionId) return
    drain(rec, 'front')
    const kind = u.sessionUpdate
    // The text of a stopped reply ends where it was stopped.
    if (kind === 'agent_message_chunk' && u.content?.type === 'text' && !f.stopped) {
      if (f.textBreak) f.text += '\n\n'
      f.textBreak = false
      f.text += u.content.text
      if (f.entry) {
        f.entry.text = f.text
        showEntry(rec, f.entry)
      } else if (f.text.trim()) {
        f.entry = { id: randomUUID(), at: now(), role: 'employee', text: f.text, streaming: true }
        addEntry(rec, f.entry)
      }
    } else if (kind === 'tool_call') f.textBreak = !!f.entry
    else if (kind === 'session_info_update' && u._meta?.kiro?.kind === 'turn_completion') {
      addCredits(rec, turnCredits(u._meta.kiro))
      changed(rec)
    }
  }

  /** Ends the reply being streamed; text after this starts a new entry. */
  function finishReply(rec: Rec) {
    const f = rec.front
    if (f.entry) {
      f.entry.streaming = false
      showEntry(rec, f.entry)
    }
    f.entry = undefined
    f.text = ''
    f.textBreak = false
  }

  /**
   * Stops the side chat's reply. It runs tools without asking, so the user has
   * to be able to end it. `why` is shown when it was not the user who did.
   */
  function cancelReply(rec: Rec, why?: 'untrusted') {
    const f = rec.front
    if (!f.busy || f.stopped) return
    f.stopped = true
    if (f.prompted) f.client?.notify('session/cancel', { sessionId: rec.e.frontSessionId })
    // Closing the process ends a turn that does not end by itself.
    f.killTimer = setTimeout(() => closeFront(rec), timing.cancelGraceMs)
    finishReply(rec)
    say(rec, 'interrupted', why)
    changed(rec)
  }

  function frontCall(rec: Rec, tool: string, args: any) {
    const { e } = rec
    finishReply(rec)
    if (tool === 'submit_task_card') {
      const v = validateProposal(args, timing.minSeconds)
      if (!v.ok) say(rec, 'error', v.error)
      else {
        // Computer use and the limits stay as the user set them. A finished or
        // stopped task gets new work, which starts from the defaults.
        const over = e.phase === 'done' || e.phase === 'stopped'
        const { computerUse, maxWakesPerDay, maxCreditsPerDay } = (!over && e.card) || v.card
        e.proposal = { ...v.card, computerUse, maxWakesPerDay, maxCreditsPerDay }
        e.proposalRev++
        say(rec, 'proposal', e.proposal.title)
      }
      changed(rec)
    } else if (tool === 'relay_instruction') {
      if (typeof args.text === 'string' && args.text.trim()) relay(rec, args.text.trim().slice(0, 20_000))
    } else if (tool === 'control_task') {
      if (args.action === 'pause') pauseRec(rec)
      else if (args.action === 'stop') stopRec(rec)
      // Going past a daily limit takes the user (Resume, or applying a new card), not the model's word.
      else if (args.action === 'resume' && atLimit(e)) {
        say(rec, 'limit', 'resume-needs-button')
        changed(rec)
      } else if (args.action === 'resume') resumeRec(rec)
    }
  }

  function closeFront(rec: Rec) {
    const f = rec.front
    clearTimeout(f.idle)
    const client = f.client
    if (!client) return
    f.client = null
    f.loading = false
    f.closing = Promise.all([f.closing, client.close()]).then(() => {})
  }

  // ---- Instructions for the worker ------------------------------------------------

  function relay(rec: Rec, text: string) {
    const { e } = rec
    if (e.phase === 'done' || e.phase === 'stopped') {
      say(rec, 'error', 'not-running')
      return changed(rec)
    }
    const instruction: Instruction = { id: randomUUID(), text, at: now() }
    e.inbox.push(instruction)
    say(rec, 'relayed', text)
    // The answer is what the worker waits for.
    if (e.phase === 'paused' && e.pauseReason === 'needs-user') return resumeRec(rec)
    const run = rec.run
    if (run?.prompted && !run.cancel) void steer(rec, run, instruction)
    else if (!run) rec.internal.urgent = true
    changed(rec)
    kick(rec)
  }

  async function steer(rec: Rec, run: Run, instruction: Instruction) {
    run.steered.add(instruction.id)
    try {
      const r = await rec.worker.client?.request('_session/steer', { sessionId: rec.e.workerSessionId, message: instruction.text })
      if (typeof r?.messageId === 'string') instruction.steerId ??= r.messageId
    } catch {
      // Not steerable (older kiro-cli, or the turn just ended): it stays queued.
    }
  }

  // ---- Scheduler ------------------------------------------------------------------

  function tick() {
    for (const rec of records.values()) {
      safe(() => {
        const { e } = rec
        // Chats restart their process on a trust change; an idle side chat's goes
        // too, and a reply being written with everything approved is stopped.
        if (rec.front.client && rec.front.trust === 'trusted' && untrusted(e.cwd)) {
          if (rec.front.busy) cancelReply(rec, 'untrusted')
          else closeFront(rec)
        }
        // Trust can be withdrawn while a run or a check script is going.
        const executing = (rec.run && !rec.run.cancelSent) || (rec.script && !rec.script.aborted)
        if (executing && untrusted(e.cwd)) return distrust(rec)
        // Before the phase check: a paused employee's folder comes back too.
        folderBack(rec)
        if (e.phase !== 'active' || !e.card || rec.run || holdForFolder(rec)) return
        if (e.card.mode === 'continuous' && !rec.checking && now() >= (e.nextCheckAt ?? 0)) {
          check(rec).catch((err) => console.warn('digital employee:', err))
        }
        kick(rec)
      })
    }
  }

  function addPending(rec: Rec, reason: string) {
    const p = rec.internal.pending
    if (!p.includes(reason)) p.push(reason)
    if (p.length > 10) p.splice(0, p.length - 10)
  }

  /** Looks for a reason to wake, without calling a model. */
  async function check(rec: Rec) {
    const { e, internal } = rec
    const card = e.card!
    const trigger = card.trigger!
    if (trigger.type === 'interval') {
      addPending(rec, 'scheduled check')
      e.nextCheckAt = now() + trigger.everySeconds * 1000
      return changed(rec)
    }
    // The script runs outside kiro-cli, and trust may have been withdrawn since.
    if (trigger.type === 'script' && untrusted(e.cwd)) return pauseUntrusted(rec)
    const abort = new AbortController()
    rec.checking = abort
    const over = () => !alive(rec) || abort.signal.aborted || e.phase === 'stopped'
    const stale = () => over() || e.card !== card
    try {
      if (trigger.type === 'files') {
        const problems: WatchProblem[] = []
        let snap = watchSnapshot(rec, trigger.paths, problems)
        noteWatch(rec, problems)
        if (isEmptyDiff(diffSnapshots(rec.baseline, snap))) return
        // Let a burst of changes finish before waking for them.
        for (let i = 0; i < 6; i++) {
          await sleep(timing.settleMs, undefined, { signal: abort.signal })
          if (stale()) return
          const next = watchSnapshot(rec, trigger.paths)
          const settled = isEmptyDiff(diffSnapshots(snap, next))
          snap = next
          if (settled) break
        }
        if (!isEmptyDiff(diffSnapshots(rec.baseline, snap))) addPending(rec, FILES_CHANGED)
      } else {
        const stateDir = join(dirOf(rec), 'script-state')
        mkdirSync(stateDir, { recursive: true })
        rec.script = abort.signal
        const reason = await runCheckScript(trigger.script, { cwd: e.cwd, env: { EMPLOYEE_STATE_DIR: stateDir }, signal: abort.signal })
        if (over()) return
        // A script may consume what it reports, so its output counts even if a
        // new card was confirmed while it ran.
        if (reason) addPending(rec, reason)
        if (stale()) return changed(rec)
        if (internal.scriptFailures) e.error = undefined
        internal.scriptFailures = 0
      }
    } catch (err) {
      // With the folder gone (see holdForFolder) a script cannot even start.
      if (stale() || !isDirectory(e.cwd)) return
      internal.scriptFailures++
      e.error = message(err)
      if (e.phase === 'active' && internal.scriptFailures >= timing.maxFailures) {
        pauseFor(rec, 'errors')
        say(rec, 'error', e.error)
        notify(rec, 'error', e.error)
      }
    } finally {
      if (rec.checking === abort) rec.checking = rec.script = undefined
      if (!stale()) {
        e.nextCheckAt = now() + trigger.everySeconds * 1000
        changed(rec)
      }
    }
  }

  /** The watched files now. What cannot be read keeps its last state: it was not removed. */
  function watchSnapshot(rec: Rec, paths: string[], problems: WatchProblem[] = []): Snapshot {
    const snap = takeSnapshot(rec.e.cwd, paths, problems)
    for (const { path, problem } of problems) {
      if (problem !== 'unreadable') continue
      for (const k of Object.keys(rec.baseline)) if (k === path || k.startsWith(path + sep)) snap[k] = rec.baseline[k]
    }
    return snap
  }

  /**
   * Files that cannot be seen look like no change, so the user is told: once per
   * problem and card, or a folder that keeps coming and going floods the chat.
   */
  function noteWatch(rec: Rec, problems: WatchProblem[]) {
    const { e, internal } = rec
    const current = problems.slice(0, 5).map((p) => ({ path: pathLabel(p.path, e.cwd), problem: p.problem }))
    e.watchProblems = current.length ? current : undefined
    for (const p of current) {
      const text = `${p.problem}:${p.path}`
      if (internal.watchTold.includes(text)) continue
      internal.watchTold.push(text)
      say(rec, 'watch', text)
      notify(rec, p.problem === 'no-folder' ? 'folder' : 'watch', text)
    }
  }

  /**
   * Holds an employee whose main folder is not there (renamed or moved before the
   * setting changed, deleted, or on a disk that is not connected): its checks and
   * runs could only fail. The user is told as for a watched path, and it carries
   * on once the folder is back or the project has a new one.
   */
  function holdForFolder(rec: Rec): boolean {
    if (isDirectory(rec.e.cwd)) return false
    if (!notedGone(rec.e)) {
      noteWatch(rec, [{ path: rec.e.cwd, problem: 'no-folder' }])
      changed(rec)
    }
    return true
  }

  const notedGone = (e: Employee) => !!e.watchProblems?.some((p) => p.problem === 'no-folder')

  /**
   * The main folder is there again: the note of holdForFolder goes, and a round
   * that ended while it was missing is applied to the files as they are now, so
   * that what it wrote or moved away does not wake it again.
   */
  function folderBack(rec: Rec) {
    const { e, unread } = rec
    if ((!unread && !notedGone(e)) || !isDirectory(e.cwd)) return
    rec.unread = undefined
    if (unread && e.card?.trigger?.type === 'files') {
      absorb(rec, rec.baseline, watchSnapshot(rec, e.card.trigger.paths), unread.run, unread.done)
      saveBaseline(rec)
    }
    if (notedGone(e)) {
      e.watchProblems = undefined
      changed(rec)
    }
  }

  /** Whether an idle, active employee should start a run now. */
  function due(rec: Rec, t: number): boolean {
    const i = rec.internal
    const instructions = rec.e.inbox.some((x) => !x.delivered)
    const continuation = i.continueAt !== undefined && t >= i.continueAt
    if (!i.pending.length && !i.dropped.length && !instructions && !continuation && !i.interrupted) return false
    if (i.urgent) return true
    if (t < (i.notBefore ?? 0)) return false
    // Trigger wakes keep a minimum distance from the previous run.
    if (!instructions && !continuation && !i.interrupted) return t >= (i.lastRunEnd ?? 0) + timing.minSeconds * 1000
    return true
  }

  const drivesComputer = (card: TaskCard) => card.computerUse && !!deps.computerServer()

  function kick(rec: Rec) {
    const { e } = rec
    if (!alive(rec) || e.phase !== 'active' || !e.card || rec.run || !isDirectory(e.cwd) || !due(rec, now())) return
    // There is one mouse and keyboard: one run at a time drives them.
    if (drivesComputer(e.card) && [...records.values()].some((r) => r.run?.computer)) {
      if (!e.waitingForComputer) {
        e.waitingForComputer = true
        changed(rec)
      }
      return
    }
    startRun(rec)
  }

  // ---- Worker runs -------------------------------------------------------------------

  function startRun(rec: Rec) {
    const { e, internal } = rec
    const card = e.card!
    e.waitingForComputer = undefined
    // Reports left by a run that was cut off; nothing else applies without a run.
    drain(rec, 'worker')
    // A relayed instruction can start a run before the next tick sees the folder back.
    folderBack(rec)
    const t = now()
    const waiting = e.inbox.filter((i) => !i.delivered)
    const continuation = internal.continueAt !== undefined && t >= internal.continueAt
    let reasons = internal.pending
    // A prompt names so many changed files; the rest stay for later rounds.
    const dropped = internal.dropped.slice(0, listCap)
    let snapshot: Snapshot | undefined
    let changes: SnapshotDiff | undefined
    let held: Set<string> | undefined
    if (card.trigger?.type === 'files' && reasons.includes(FILES_CHANGED)) {
      const problems: WatchProblem[] = []
      const next = watchSnapshot(rec, card.trigger.paths, problems)
      noteWatch(rec, problems)
      const diff = diffSnapshots(rec.baseline, next)
      if (isEmptyDiff(diff)) {
        // Changed and changed back.
        internal.pending = reasons = reasons.filter((r) => r !== FILES_CHANGED)
        if (!reasons.length && !dropped.length && !waiting.length && !continuation && !internal.interrupted) {
          internal.urgent = false
          return changed(rec)
        }
      } else {
        snapshot = next
        const split = splitDiff(diff, listCap - dropped.length, next)
        changes = split.first
        held = split.rest
      }
    }
    const lines = [...dropped, ...(changes ? changeLines(changes, e.cwd) : [])]
    const later = internal.dropped.length - dropped.length + (held?.size ?? 0)
    // The reasons with the changed files in them, written as `list`.
    const withFiles = (list: string) => {
      if (!lines.length) return reasons
      const text = `files changed: ${list}`
      return reasons.includes(FILES_CHANGED) ? reasons.map((r) => (r === FILES_CHANGED ? text : r)) : [...reasons, text]
    }
    // The prompt names every file it is given, the wake history only the first few.
    const shownReasons = withFiles(lines.join(', ') + (later ? `, and ${later} more that later rounds will list` : ''))

    const counts = today(rec)
    const limit = counts.wakes >= card.maxWakesPerDay ? 'daily-wake-limit' : counts.credits >= card.maxCreditsPerDay ? 'daily-credit-limit' : undefined
    if (limit) {
      pauseFor(rec, limit)
      say(rec, 'limit', limit)
      notify(rec, 'limit', limit)
      return changed(rec)
    }
    // Trust may have been withdrawn since the task started.
    if (untrusted(e.cwd)) return pauseUntrusted(rec)

    const reason = withFiles(describeChanges(lines)).join('; ') || (waiting.length ? 'new instructions' : internal.interrupted === true ? 'resumed' : 'continuing the task')
    const run: Run = {
      card,
      cwd: e.cwd,
      computer: drivesComputer(card),
      wake: { at: t, reason, outcome: 'running', credits: 0 },
      started: t,
      reasons,
      shownReasons,
      interrupted: internal.interrupted,
      continuation,
      snapshot,
      changes,
      held,
      dropped: dropped.length,
      prompted: false,
      cancelSent: false,
      sent: new Set(),
      steered: new Set(),
      injected: new Set(),
      tools: new Map(),
      textBreak: true
    }
    counts.wakes++
    e.wakes.push(run.wake)
    if (e.wakes.length > WAKE_CAP) e.wakes.splice(0, e.wakes.length - WAKE_CAP)
    e.run = { state: 'starting', since: t, reason }
    rec.run = run
    internal.taken = reasons
    internal.pending = []
    internal.interrupted = false
    internal.urgent = false
    internal.continueAt = undefined
    changed(rec)
    updateAwake()
    drive(rec, run).catch((err) => console.warn('digital employee:', err))
  }

  /** One worker turn: connect, open the session, prompt. */
  async function drive(rec: Rec, run: Run) {
    // False once paused or stopped before the prompt, or shut down.
    const current = () => alive(rec) && rec.run === run
    const { e, internal } = rec
    try {
      await rec.worker.closing
      if (!current()) return
      const client = openWorker(rec)
      await client.initialize()
      if (!current()) return
      const rules = workerSteering(e.cwd, run.card)
      const meta = sessionMeta(client, e.cwd, ['allow-all'], 'digital-employee-worker', rules)
      const session = await openSession(client, e.workerSessionId, { cwd: e.cwd, ...sessionFolders(rec), mcpServers: mcpServers(rec, 'worker', run.card), ...meta }, workerHooks(rec))
      if (!current()) return
      // An empty replay means the history is gone: brief the agent again.
      const lost = !session.fresh && !rec.worker.replayedPrompt
      // A new or emptied session never knew another folder.
      if (session.fresh || lost) internal.movedWorker = undefined
      const autopilot = session.result?.configOptions?.find((o: any) => o?.id === 'autopilot')
      if (autopilot?.currentValue === 'off') {
        await client.request('session/set_config_option', { sessionId: session.sessionId, configId: 'autopilot', value: 'on' })
        if (!current()) return
      }
      // Trust may have been withdrawn while the session opened.
      if (untrusted(e.cwd)) return distrust(rec)
      const waiting = e.inbox.filter((i) => !i.delivered)
      // This session has not had the rules yet, or lost them with its history.
      const unbriefed = internal.briefed !== session.sessionId || lost
      const text = wakePrompt({
        card: run.card,
        reasons: run.shownReasons,
        interrupted: run.interrupted,
        instructions: waiting.map((i) => i.text),
        progress: e.progress,
        rules: unbriefed ? rules : undefined,
        // A new or emptied session does not hold the copied chat session.
        inherited: unbriefed && !session.fresh && !lost ? e.source?.title : undefined,
        moved: internal.movedWorker === undefined ? undefined : { from: internal.movedWorker, to: e.cwd, gone: !isDirectory(internal.movedWorker) }
      })
      for (const i of waiting) {
        i.delivered = true
        run.sent.add(i.id)
        say(rec, 'delivered', i.text)
      }
      internal.sent = [...run.sent]
      internal.briefed = session.sessionId
      logWorker(rec, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text }, _meta: { kiro: { replay: true } } })
      run.prompted = true
      e.run!.state = 'working'
      changed(rec)
      const r = await client.request('session/prompt', { sessionId: session.sessionId, prompt: [{ type: 'text', text }] })
      finishRun(rec, run, r?.stopReason ?? 'end_turn')
    } catch (err) {
      finishRun(rec, run, 'error', err)
    }
  }

  function openWorker(rec: Rec): AgentClient {
    const client: AgentClient = new AgentClient(deps.spawnAgent, { cwd: rec.e.cwd, trust: 'trusted' }, {
      update: (sessionId, u) => {
        if (rec.worker.client === client && alive(rec)) workerUpdate(rec, sessionId, u)
      },
      permission: (params) => (rec.worker.client !== client || rec.run?.cancelSent || untrusted(rec.e.cwd) ? cancelled : choosePermission(params)),
      openUrl: (url, what) => openedUrl(rec, url, what),
      notification: (method, params) => {
        if (rec.worker.client === client && method === '_kiro/mcp/status') mcpStatus(rec, params?.servers)
      }
    })
    rec.worker.client = client
    return client
  }

  /** Appends, keeping about the last `logCap` items without trimming on each one. */
  function keep(list: unknown[], item: unknown) {
    list.push(item)
    if (list.length > logCap * 2) list.splice(0, list.length - logCap)
  }

  function workerHooks(rec: Rec): SessionHooks {
    const resetLog = (updates: unknown[]) => {
      rec.worker.log = updates
      safe(() => deps.emit({ type: 'worker', id: rec.e.id, updates: updates.slice(), reset: true }))
    }
    return {
      loading: (on, ok) => {
        const w = rec.worker
        w.loading = on
        if (on) {
          w.replay = []
          w.replayedPrompt = false
        }
        // The replayed history replaces the log, so nothing shows twice.
        else if (ok) resetLog(w.replay.splice(0).slice(-logCap))
      },
      created: (id) => {
        if (rec.e.workerSessionId && rec.worker.log.length) resetLog([])
        rec.e.workerSessionId = id
        save(rec)
      }
    }
  }

  function logWorker(rec: Rec, update: unknown) {
    const log = rec.worker.log
    log.push(update)
    if (log.length > logCap) log.splice(0, log.length - logCap)
    safe(() => deps.emit({ type: 'worker', id: rec.e.id, updates: [update] }))
  }

  function workerUpdate(rec: Rec, sessionId: string, u: any) {
    const { e, internal, worker } = rec
    if (sessionId !== e.workerSessionId) return
    if (worker.loading) {
      if (u.sessionUpdate === 'user_message_chunk') worker.replayedPrompt = true
      keep(worker.replay, u)
      return
    }
    drain(rec, 'worker')
    logWorker(rec, u)
    // Late history replay only belongs in the log.
    if (u._meta?.kiro?.replay) return
    const run = rec.run
    switch (u.sessionUpdate) {
      case 'tool_call':
      case 'tool_call_update':
        if (run) trackTool(rec, run, u)
        break
      case 'plan':
        if (Array.isArray(u.entries)) {
          e.plan = u.entries.slice(0, 50).map((p: any) => ({ content: String(p?.content ?? ''), status: p?.status, priority: p?.priority }))
          publish(rec)
        }
        break
      case 'agent_message_chunk':
        if (u.content?.type === 'text') {
          const separator = run?.textBreak && internal.lastText ? '\n' : ''
          if (run) run.textBreak = false
          internal.lastText = (internal.lastText + separator + u.content.text).slice(-2000)
        }
        break
      case 'session_info_update':
        workerInfo(rec, u._meta?.kiro)
        break
    }
  }

  function trackTool(rec: Rec, run: Run, u: any) {
    const tool = run.tools.get(u.toolCallId) ?? { status: 'pending', paths: [] as string[] }
    if (u.kind) tool.kind = u.kind
    if (u.title) tool.title = u.title
    if (u.status) tool.status = u.status
    if (['edit', 'delete', 'move'].includes(tool.kind ?? '')) {
      for (const l of Array.isArray(u.locations) ? u.locations : []) if (typeof l?.path === 'string') tool.paths.push(l.path)
    }
    for (const c of Array.isArray(u.content) ? u.content : []) if (c?.type === 'diff' && typeof c.path === 'string') tool.paths.push(c.path)
    run.tools.set(u.toolCallId, tool)
    run.textBreak = true
    const step = inFlight(run).at(-1)?.title
    if (rec.e.run && rec.e.run.step !== step) {
      rec.e.run.step = step
      publish(rec)
    }
    // Pause waits for the current step, then cancels.
    if (run.cancel && !inFlight(run).length) sendCancel(rec, run)
  }

  function inFlight(run: Run) {
    return [...run.tools.values()].filter((t) => t.status === 'pending' || t.status === 'in_progress')
  }

  function workerInfo(rec: Rec, kiro: any) {
    const run = rec.run
    if (kiro?.kind === 'turn_completion') {
      addCredits(rec, turnCredits(kiro), run?.wake)
      return changed(rec)
    }
    if (!run || (kiro?.kind !== 'steering_queued' && kiro?.kind !== 'steering_injected')) return
    // The notification can arrive before the reply to _session/steer.
    const instruction =
      rec.e.inbox.find((i) => i.steerId === kiro.messageId) ??
      rec.e.inbox.find((i) => !i.steerId && run.steered.has(i.id) && i.text === kiro.content)
    if (!instruction) return
    instruction.steerId = kiro.messageId
    if (kiro.kind === 'steering_injected' && !run.injected.has(instruction.id)) {
      instruction.delivered = true
      run.injected.add(instruction.id)
      say(rec, 'delivered', instruction.text)
      changed(rec)
    }
  }

  function workerCall(rec: Rec, tool: string, args: any) {
    const run = rec.run
    if (tool === 'report_progress' && typeof args.summary === 'string') {
      const summary = args.summary.slice(0, 2000)
      rec.e.progress.push({ at: now(), summary })
      if (rec.e.progress.length > PROGRESS_CAP) rec.e.progress.splice(0, rec.e.progress.length - PROGRESS_CAP)
      if (run) run.note = summary
      if (args.notify === true) {
        say(rec, 'report', summary)
        notify(rec, 'report', summary)
      }
      changed(rec)
    } else if (tool === 'ask_user' && run && typeof args.question === 'string') run.question = args.question.slice(0, 4000)
    else if (tool === 'finish_task' && run && (run.card.mode === 'once' || run.card.endsWhen) && typeof args.summary === 'string') {
      run.finish = args.summary.slice(0, 4000)
    }
  }

  function sendCancel(rec: Rec, run: Run) {
    if (run.cancelSent) return
    run.cancelSent = true
    rec.worker.client?.notify('session/cancel', { sessionId: rec.e.workerSessionId })
  }

  /** Cancels without waiting for the step, and closes the connection in case kiro-cli does not answer. */
  function cancelNow(rec: Rec, run: Run) {
    sendCancel(rec, run)
    clearTimeout(run.killTimer)
    run.killTimer = setTimeout(() => closeWorker(rec), 5000)
  }

  function closeWorker(rec: Rec) {
    const w = rec.worker
    const client = w.client
    if (!client) return
    w.client = null
    w.loading = false
    w.closing = Promise.all([w.closing, client.close()]).then(() => {})
  }

  function finishRun(rec: Rec, run: Run, stopReason: string, error?: unknown) {
    // Abandoned before the prompt, or shutting down (then the run stays recorded).
    if (!alive(rec) || rec.run !== run) return
    // A run that fails with its folder gone (see holdForFolder) failed for that:
    // it waits for the folder. One never asked for is taken back.
    const gone = !isDirectory(rec.e.cwd)
    if (error !== undefined && gone && !run.prompted) {
      withdraw(rec, run)
      return changed(rec)
    }
    drain(rec, 'worker')
    const { e, internal } = rec
    const t = now()
    rec.run = null
    e.run = undefined
    clearTimeout(run.killTimer)
    internal.taken = []
    internal.sent = []
    internal.lastRunEnd = t
    run.wake.ms = t - run.started
    run.wake.summary = run.finish ?? run.question ?? run.note
    const failure = error !== undefined ? message(error) : stopReason === 'cancelled' ? 'The turn was cancelled' : undefined
    const declared = run.finish !== undefined || run.question !== undefined
    if (run.cancel === 'stop') run.wake.outcome = 'stopped'
    else if (failure && !declared && (run.cancel || gone)) pausedRun(rec, run)
    else if (failure && !declared) failedRun(rec, run, failure)
    else succeeded(rec, run, stopReason)
    if (run.prompted) logWorker(rec, { sessionUpdate: 'sc_turn_end', stopReason, elapsedMs: run.wake.ms })
    closeWorker(rec)
    updateAwake()
    changed(rec)
  }

  /** Puts back the wake reasons of a run whose round is not done. */
  function requeue(rec: Rec, run: Run) {
    const { e, internal } = rec
    internal.pending = [...new Set([...run.reasons, ...internal.pending])]
    if (run.card === e.card) return
    // A card confirmed since may watch other things: name the files that the
    // next check would not find again.
    const trigger = e.card?.trigger?.type === 'files' ? e.card.trigger : undefined
    if (!trigger) internal.pending = internal.pending.filter((r) => r !== FILES_CHANGED)
    if (!run.changes) return
    const found = trigger && diffSnapshots(rec.baseline, watchSnapshot(rec, trigger.paths))
    const again = new Set(found ? [...found.added, ...found.modified, ...found.removed] : [])
    // A watched file that is gone (the worker moved it) leaves nothing to hand over.
    const lost = filterDiff(run.changes, (p) => !again.has(p) && !(watches(e.card!, p, e.cwd) && !existsSync(p)))
    internal.dropped.push(...changeLines(lost, e.cwd))
  }

  /** Puts back what a run that did not finish had taken. */
  function restore(rec: Rec, run: Run) {
    const { e } = rec
    requeue(rec, run)
    // Steered messages the agent saw are part of its session now.
    e.inbox = e.inbox.filter((i) => !run.injected.has(i.id))
    for (const i of e.inbox) {
      i.delivered = false
      i.steerId = undefined
    }
  }

  /** A run cancelled for a pause, or to restart under a changed card. */
  function pausedRun(rec: Rec, run: Run) {
    run.wake.outcome = run.cancel === 'restart' ? 'restarted' : 'paused'
    restore(rec, run)
    rec.internal.interrupted = true
    // Restarting, or resumed (or a card confirmed) before the cancel landed:
    // carry on now.
    if (rec.e.phase === 'active') rec.internal.urgent = true
  }

  /** A pause, stop or new card before the prompt went out: nothing has been done yet. */
  function abandon(rec: Rec, run: Run) {
    rec.run = null
    rec.e.run = undefined
    rec.internal.taken = []
    restore(rec, run)
    rec.internal.interrupted = run.interrupted
    if (run.continuation) rec.internal.continueAt = now()
    closeWorker(rec)
    updateAwake()
  }

  /** Takes back a run that had not prompted, as if it had not been started. */
  function withdraw(rec: Rec, run: Run) {
    rec.e.wakes = rec.e.wakes.filter((w) => w !== run.wake)
    const counts = today(rec)
    counts.wakes = Math.max(0, counts.wakes - 1)
    abandon(rec, run)
  }

  function failedRun(rec: Rec, run: Run, failure: string) {
    const { e, internal } = rec
    run.wake.outcome = 'error'
    run.wake.summary = failure
    restore(rec, run)
    internal.interrupted = run.interrupted
    internal.failures++
    e.error = failure
    internal.notBefore = now() + timing.retryMs * internal.failures
    // A continuation has no reason of its own to bring it back.
    if (run.continuation) internal.continueAt = internal.notBefore
    if (e.phase === 'active' && internal.failures >= timing.maxFailures) {
      pauseFor(rec, 'errors')
      say(rec, 'error', failure)
      notify(rec, 'error', failure)
    }
  }

  function succeeded(rec: Rec, run: Run, stopReason: string) {
    const { e, internal } = rec
    internal.failures = 0
    // The session knows the run's folder now; if the project moved since, the next prompt says so.
    internal.movedWorker = run.cwd === e.cwd ? undefined : run.cwd
    // A run that ends while paused for errors keeps saying why.
    if (!(e.phase === 'paused' && e.pauseReason === 'errors')) e.error = undefined
    e.inbox = e.inbox.filter((i) => !run.sent.has(i.id) && !run.injected.has(i.id))
    // finish_task from a run set up for an earlier card says nothing about this
    // one: the next round goes by the new card.
    const sameCard = run.card === e.card
    // A turn that hit one of kiro-cli's limits has not done its round, unless
    // the agent said where it got to.
    const cutOff =
      (stopReason === 'max_turn_requests' || stopReason === 'max_tokens') && run.question === undefined && !(run.finish !== undefined && sameCard)
    if (cutOff) requeue(rec, run)
    // Changed files left for a later round, unless the worker dealt with them.
    let held = false
    if (e.card?.trigger?.type === 'files') {
      // A folder that is gone (see holdForFolder) shows nothing: the round has
      // handled what it was given, as that was when it started. What it wrote or
      // moved away is applied once the folder can be read (see folderBack).
      const gone = !isDirectory(e.cwd)
      if (gone) rec.unread = { run, done: !cutOff }
      const current = gone ? { ...rec.baseline, ...run.snapshot } : watchSnapshot(rec, e.card.trigger.paths)
      absorb(rec, rec.baseline, current, run, !cutOff)
      saveBaseline(rec)
      held = !cutOff && !isEmptyDiff(filterDiff(diffSnapshots(rec.baseline, current), (p) => !!run.held?.has(p)))
      if (held) addPending(rec, FILES_CHANGED)
    }
    if (!cutOff) internal.dropped.splice(0, run.dropped)
    // Instructions the worker never got, or files it has yet to be given: a
    // finished task is not done with them.
    const left = e.inbox.length > 0
    const more = held || internal.dropped.length > 0
    const finished = run.finish !== undefined && !left && !more && sameCard
    run.wake.outcome = finished ? 'finished' : run.question !== undefined ? 'asked' : cutOff ? 'cut-off' : 'ok'
    // The new card gets a round to settle an earlier finish_task: a watch with
    // nothing new would otherwise never end.
    if (run.finish !== undefined && !sameCard && e.card!.mode === 'continuous' && e.card!.endsWhen) addPending(rec, FINISH_RECHECK)
    if (finished) {
      e.phase = 'done'
      e.pauseReason = e.error = undefined
      e.result = run.finish
      e.nextCheckAt = undefined
      e.watchProblems = undefined
      internal.pending = []
      say(rec, 'finished', run.finish)
      notify(rec, 'finished', run.finish!)
    } else if (run.question !== undefined) {
      pauseFor(rec, 'needs-user')
      e.question = run.question
      say(rec, 'question', run.question)
      notify(rec, 'question', run.question)
    } else if (stopReason === 'refusal') {
      pauseFor(rec, 'needs-user')
      say(rec, 'error', 'refusal')
      notify(rec, 'question', 'refusal')
    } else {
      if (e.card!.mode === 'continuous') {
        e.nextCheckAt = now() + e.card!.trigger!.everySeconds * 1000
        if (!cutOff) internal.continuations = 0
      }
      // A one-time task goes on until finish_task, and a cut-off round in any
      // mode. Instructions or files still to hand over bring a round of their own.
      if (cutOff || (e.card!.mode === 'once' && !left && !more && e.phase === 'active')) carryOn(rec, cutOff)
    }
    if (left && e.phase === 'active') internal.urgent = true
  }

  /** Schedules the rest of an unfinished task or round, or asks the user after too many. */
  function carryOn(rec: Rec, cutOff: boolean) {
    const { e, internal } = rec
    if (cutOff) internal.interrupted = 'limit'
    if (e.phase !== 'active') return
    if (internal.continuations >= timing.maxContinuations) {
      pauseFor(rec, 'needs-user')
      say(rec, 'limit', 'continuation-limit')
      return notify(rec, 'limit', 'continuation-limit')
    }
    internal.continuations++
    if (cutOff) {
      internal.notBefore = now() + timing.continueDelayMs
      say(rec, 'limit', 'cut-off')
    } else internal.continueAt = now() + timing.continueDelayMs
  }

  /**
   * Applies a run to a baseline of a watch that now sees `current`: if the round
   * is `done`, what it was given is handled. Its own edits must not wake it
   * again, while changes others made during the run still do.
   */
  function absorb(rec: Rec, baseline: Snapshot, current: Snapshot, run: Run, done: boolean) {
    const { cwd } = rec.e
    const given = [...(run.changes?.added ?? []), ...(run.changes?.modified ?? [])]
    for (const p of given) {
      // Files the run was woken for that are gone now were moved or removed by
      // the worker, usually with shell commands, which report no paths.
      if (!(p in current)) delete baseline[p]
      else if (done) baseline[p] = run.snapshot![p]
    }
    if (done) for (const p of run.changes?.removed ?? []) delete baseline[p]
    const edited = [...run.tools.values()].filter((t) => t.status !== 'failed').flatMap((t) => t.paths)
    // Tool calls name files in the run's folder, by its real path or not. The
    // project may have moved since.
    const move = relocator(run.card, run.cwd, cwd)
    const real = realPath(run.cwd)
    for (let p of edited) {
      p = resolve(run.cwd, p)
      if (real !== run.cwd && p.startsWith(real + sep)) p = run.cwd + p.slice(real.length)
      p = move(p)
      // While the round is not done, an edited file it was given, or is still
      // to be given, is still to do.
      if (!done && (given.includes(p) || run.held?.has(p))) continue
      if (p in current) baseline[p] = current[p]
      else if (p in baseline) delete baseline[p]
      else {
        // A folder that was moved or deleted: take everything under it.
        for (const k of Object.keys(baseline)) if (k.startsWith(p + sep) && !(k in current)) delete baseline[k]
        for (const k of Object.keys(current)) if (k.startsWith(p + sep)) baseline[k] = current[k]
      }
    }
  }

  // ---- Card revisions ---------------------------------------------------------------

  /**
   * Moves what the old files watch had not handled onto a revised card. Files
   * the card still watches keep their last handled state in `snap`, its new
   * baseline, so the next check finds them; the others are queued by name for
   * the next rounds. `run` is the run working right now, if any.
   */
  function carryOver(rec: Rec, from: string[], card: TaskCard, snap: Snapshot, run: Run | null) {
    const { cwd } = rec.e
    const current = watchSnapshot(rec, from)
    // Seen by the new watch, or removed from under one of its paths.
    const kept = (p: string) => p in snap || (!(p in current) && watches(card, p, cwd))
    // What a working run was given, and what it wrote, is in its hands.
    const taken = { ...rec.baseline }
    if (run) absorb(rec, taken, current, run, true)
    const named = filterDiff(diffSnapshots(taken, current), (p) => !kept(p))
    const waiting = diffSnapshots(rec.baseline, current)
    for (const p of [...waiting.modified, ...waiting.removed]) if (kept(p)) snap[p] = rec.baseline[p]
    for (const p of waiting.added) delete snap[p]
    rec.internal.dropped.push(...changeLines(named, cwd))
  }

  // ---- Controls ---------------------------------------------------------------------

  function pauseFor(rec: Rec, reason: PauseReason) {
    rec.e.phase = 'paused'
    rec.e.pauseReason = reason
    rec.e.waitingForComputer = undefined
  }

  /** Approvals are automatic, so nothing runs in an untrusted workspace. */
  function pauseUntrusted(rec: Rec) {
    pauseFor(rec, 'errors')
    rec.e.error = 'untrusted'
    say(rec, 'error', 'untrusted')
    notify(rec, 'error', 'untrusted')
    changed(rec)
  }

  /** A workspace that is no longer trusted stops the work at once, without waiting for the step. */
  function distrust(rec: Rec) {
    rec.checking?.abort()
    const run = rec.run
    if (run && !run.prompted) {
      run.wake.outcome = 'paused'
      abandon(rec, run)
    } else if (run) {
      run.cancel = 'pause'
      rec.e.run!.state = 'pausing'
      cancelNow(rec, run)
    }
    if (rec.e.phase === 'active' || rec.e.phase === 'paused') pauseUntrusted(rec)
  }

  function pauseRec(rec: Rec) {
    const { e } = rec
    const run = rec.run
    // A second pause does not wait for the current step.
    if (e.phase === 'paused' && run?.cancel === 'pause') return sendCancel(rec, run)
    if (e.phase !== 'active') return
    pauseFor(rec, 'user')
    say(rec, 'paused')
    if (run && !run.prompted) {
      run.wake.outcome = 'paused'
      abandon(rec, run)
    } else if (run && !run.cancel) {
      run.cancel = 'pause'
      e.run!.state = 'pausing'
      if (!inFlight(run).length) sendCancel(rec, run)
    }
    changed(rec)
  }

  function resumeRec(rec: Rec) {
    const { e, internal } = rec
    if (e.phase !== 'paused' || !e.card) return
    if (atLimit(e)) e.today = { day: dayKey(now()), wakes: 0, credits: 0 }
    e.phase = 'active'
    e.pauseReason = e.question = e.error = undefined
    internal.failures = internal.scriptFailures = internal.continuations = 0
    internal.notBefore = undefined
    say(rec, 'resumed')
    const run = rec.run
    if (run?.cancel === 'pause' && !run.cancelSent) {
      // Still finishing its step: let it carry on.
      run.cancel = undefined
      e.run!.state = 'working'
    } else if (!run && (internal.interrupted || e.card.mode === 'once' || internal.pending.length || internal.dropped.length || e.inbox.length)) {
      // An unfinished one-time task carries on. A continuous one that was idle
      // just runs for what is waiting, without being told it was cut off.
      if (e.card.mode === 'once') internal.interrupted ||= true
      internal.urgent = true
    }
    changed(rec)
    kick(rec)
  }

  function stopRec(rec: Rec) {
    const { e, internal } = rec
    if (e.phase === 'stopped' || e.phase === 'done') return
    rec.checking?.abort()
    const run = rec.run
    if (run && !run.prompted) {
      run.wake.outcome = 'stopped'
      abandon(rec, run)
    } else if (run) {
      run.cancel = 'stop'
      cancelNow(rec, run)
    } else closeWorker(rec)
    e.phase = 'stopped'
    e.pauseReason = e.question = e.nextCheckAt = e.watchProblems = e.waitingForComputer = undefined
    e.inbox = []
    internal.pending = []
    internal.dropped = []
    internal.taken = []
    internal.interrupted = internal.urgent = false
    internal.continueAt = undefined
    say(rec, 'stopped')
    changed(rec)
  }

  // ---- A project that moves ------------------------------------------------------------

  /**
   * The project whose main folder was `from` now has `to`: its employees move
   * with it. Call it in the same synchronous turn as the prefs change, so that no
   * scheduler tick sees the two apart.
   */
  function relocate(from: string, to: string) {
    if (resolve(from) === resolve(to)) return
    for (const rec of records.values()) if (resolve(rec.e.cwd) === resolve(from)) safe(() => moveEmployee(rec, to))
  }

  function moveEmployee(rec: Rec, to: string) {
    const { e, internal, front, run } = rec
    const from = e.cwd
    // A check, and the side chat's process, are tied to the old folder.
    rec.checking?.abort()
    cancelReply(rec)
    closeFront(rec)
    // A round that ended while the folder was gone counts, if it is back.
    folderBack(rec)
    // With the old folder still there, the project now uses another one: nothing
    // was renamed. What the old one has not handed over is read before e.cwd moves.
    const paths = e.card?.trigger?.type === 'files' ? e.card.trigger.paths : undefined
    const unhandled = paths && isDirectory(from) ? diffSnapshots(rec.baseline, watchSnapshot(rec, paths)) : undefined
    // Each session that knows the old folder is told in its next prompt. Moved
    // back before that, there is nothing to tell.
    const unsaid = (known: string | undefined, knows: boolean) => {
      const folder = known ?? (knows ? from : undefined)
      return folder === to ? undefined : folder
    }
    internal.movedFront = unsaid(internal.movedFront, internal.introduced || front.prompted)
    // A run under way was told its own folder.
    internal.movedWorker = unsaid(run?.prompted ? run.cwd : internal.movedWorker, !!e.workerSessionId && internal.briefed === e.workerSessionId)
    e.cwd = to
    if (paths) {
      // Watched files keep their last handled state under their new paths, so a
      // rename of the folder is no change to them.
      const move = relocator(e.card, from, to)
      rec.baseline = rekey(rec.baseline, move)
      if (unhandled) rec.baseline = switchedBaseline(rec.baseline, watchSnapshot(rec, paths), unhandled, move)
      // Absolute and ~ paths stay as written. Those into a folder that is gone are
      // reported as missing, not as removed files.
      else for (const file of Object.keys(rec.baseline)) if (file.startsWith(join(from, sep))) delete rec.baseline[file]
      saveBaseline(rec)
    }
    e.watchProblems = undefined
    internal.watchTold = []
    // Files and scripts are looked at right away. An interval keeps its schedule,
    // or the move would cost a round.
    if (e.phase === 'active' && e.card?.trigger && e.card.trigger.type !== 'interval') e.nextCheckAt = now()
    say(rec, 'moved', to)
    // A check script that names the old folder still looks there.
    const trigger = e.phase === 'active' || e.phase === 'paused' ? e.card?.trigger : undefined
    if (trigger?.type === 'script' && mentionsFolder(trigger.script, from)) say(rec, 'old-path', from)
    if (rec.unread) moveRun(rec.unread.run, relocator(rec.unread.run.card, from, to))
    if (run && !run.prompted) {
      // Nothing was asked yet: it starts over, in the new folder.
      withdraw(rec, run)
      internal.urgent = true
    } else if (run) {
      // Cut off, as for a revoked computer use, to carry on in the new folder. It
      // may end before the cancel lands, so its paths move too.
      moveRun(run, relocator(run.card, from, to))
      if (run.cancel !== 'pause' && run.cancel !== 'stop') run.cancel = 'restart'
      cancelNow(rec, run)
      e.run!.state = run.cancel === 'pause' ? 'pausing' : 'working'
    }
    changed(rec)
    kick(rec)
  }

  // ---- Startup and shutdown ------------------------------------------------------------

  /** Picks up what the app quit in the middle of. */
  function restart(rec: Rec) {
    const { e, internal } = rec
    const midRun = !!e.run
    if (midRun) {
      const wake = e.wakes.at(-1)
      if (wake?.outcome === 'running') wake.outcome = 'paused'
      internal.pending = [...new Set([...internal.taken, ...internal.pending])]
      e.inbox = e.inbox.filter((i) => !i.delivered || internal.sent.includes(i.id))
      for (const i of e.inbox) {
        i.delivered = false
        i.steerId = undefined
      }
      internal.interrupted = true
      e.run = undefined
    }
    internal.taken = []
    internal.sent = []
    drain(rec, 'front')
    drain(rec, 'worker')
    if (e.phase === 'active' && e.card) {
      if (midRun) {
        internal.urgent = false
        internal.notBefore = now() + timing.continueDelayMs
      } else if (e.card.mode === 'once' && !internal.pending.length && !internal.dropped.length && !e.inbox.length && !internal.interrupted) {
        internal.continueAt ??= now() + timing.continueDelayMs
      }
      if (e.card.mode === 'continuous') e.nextCheckAt = Math.max(now(), e.nextCheckAt ?? 0)
    }
    changed(rec)
  }

  // ---- API -------------------------------------------------------------------------------

  function init() {
    mkdirSync(deps.dir, { recursive: true })
    for (const d of readdirSync(deps.dir, { withFileTypes: true })) {
      if (!d.isDirectory() || !UUID.test(d.name)) continue
      const rec = load(d.name)
      if (rec) records.set(rec.e.id, rec)
    }
    for (const rec of records.values()) safe(() => restart(rec))
    ticker = setInterval(tick, timing.tickMs)
  }

  /** Closes everything; runs stay recorded, so they resume at the next launch. */
  function shutdown(): Promise<void> {
    if (stopped) return Promise.resolve()
    stopped = true
    clearInterval(ticker)
    const closing: Promise<unknown>[] = []
    for (const rec of records.values()) {
      rec.checking?.abort()
      clearTimeout(rec.run?.killTimer)
      closeFront(rec)
      closeWorker(rec)
      void rec.worker.loader?.close()
      closing.push(rec.front.closing, rec.worker.closing)
      save(rec)
    }
    for (const client of copying) closing.push(client.close())
    if (awake) safe(() => deps.keepAwake?.(false))
    awake = false
    return Promise.all(closing).then(() => {})
  }

  function list(): Employee[] {
    return [...records.values()].map((r) => structuredClone(r.e)).sort((a, b) => b.createdAt - a.createdAt)
  }

  function chat(id: string): ChatEntry[] {
    return structuredClone(get(id).chat)
  }

  /** The worker's session updates, replayed from kiro-cli after a relaunch. */
  async function transcript(id: string): Promise<unknown[]> {
    const rec = get(id)
    const w = rec.worker
    if (!w.log.length && rec.e.workerSessionId && !rec.run) {
      w.replaying ??= replayWorker(rec).finally(() => (w.replaying = undefined))
      await w.replaying
    }
    return w.log.slice()
  }

  async function replayWorker(rec: Rec) {
    const w = rec.worker
    const previous = w.closing
    let done = () => {}
    // A run that starts meanwhile waits until this process has exited.
    w.closing = new Promise<void>((resolve) => (done = resolve))
    let client: AgentClient | undefined
    try {
      await previous
      if (!alive(rec)) return
      const { cwd, workerSessionId } = rec.e
      const updates: unknown[] = []
      client = new AgentClient(deps.spawnAgent, { cwd, trust: untrusted(cwd) ? 'untrusted' : 'trusted' }, {
        update: (sessionId, u) => {
          if (sessionId === workerSessionId) keep(updates, u)
        },
        permission: () => cancelled,
        openUrl: () => {}
      })
      w.loader = client
      await client.initialize()
      await client.request('session/load', { sessionId: workerSessionId, cwd, ...folderParams(cwd), mcpServers: [] }, (r) => {
        if (r.ok && !rec.run && alive(rec)) w.log = updates.slice(-logCap)
      })
    } finally {
      await client?.close()
      w.loader = undefined
      done()
    }
  }

  /**
   * Copies a chat session for the two sessions of a new employee, in a process
   * of its own. The source is only read. 'vibe': a source left in plan mode
   * would keep the worker from acting. A copy that fails, is cancelled or takes
   * too long leaves none behind. `closed` resolves once the process has exited,
   * which has to happen before a copy is opened.
   */
  async function forkSource(cwd: string, sessionId: string, title: string, signal?: AbortSignal) {
    let client: AgentClient | undefined
    const copies: string[] = []
    let giveUp = () => {}
    const overdue = new Promise<never>((_, reject) => (giveUp = () => reject(new Error(COPY_TIMEOUT))))
    let timer: NodeJS.Timeout | undefined
    const deadline = (ms: number) => {
      clearTimeout(timer)
      timer = setTimeout(giveUp, ms)
    }
    // A cancelled fork gets a moment to answer, so that its copy can be deleted.
    const hurry = () => deadline(timing.cancelGraceMs)
    const exit = async (c: AgentClient) => {
      await c.close()
      copying.delete(c)
    }
    try {
      signal?.throwIfAborted()
      client = new AgentClient(deps.spawnAgent, { cwd, trust: 'trusted' }, { update: () => {}, permission: () => cancelled, openUrl: () => {} })
      copying.add(client)
      signal?.addEventListener('abort', hurry, { once: true })
      deadline(timing.copyTimeoutMs)
      await Promise.race([client.initialize(), overdue])
      if (client.capabilities?.sessionCapabilities?.fork == null) throw new Error(NO_FORK)
      const params = { sessionId, cwd, ...folderParams(cwd), mcpServers: [], _meta: { kiro: { modeId: 'vibe', title } } }
      while (copies.length < 2) {
        signal?.throwIfAborted()
        const r = await Promise.race([client.request('session/fork', params), overdue])
        if (typeof r?.sessionId !== 'string') throw new Error('session/fork returned no session')
        copies.push(r.sessionId)
      }
      signal?.throwIfAborted()
      return { front: copies[0], worker: copies[1], closed: exit(client) }
    } catch (err) {
      if (client) {
        await deleteCopies(client, copies)
        await exit(client)
      }
      signal?.throwIfAborted()
      const why = message(err)
      throw why === NO_FORK || why === COPY_TIMEOUT ? err : copyError(err)
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', hurry)
    }
  }

  /** Deletes copies no employee will use. One that cannot be deleted stays a chat session. */
  async function deleteCopies(client: AgentClient, ids: string[]) {
    if (!ids.length || client.capabilities?.sessionCapabilities?.delete == null) return
    const deleted = Promise.allSettled(ids.map((sessionId) => client.request('session/delete', { sessionId })))
    await Promise.race([deleted, sleep(timing.cancelGraceMs, undefined, { ref: false })])
  }

  /** Aborting `signal` while a session is being copied hires nobody. */
  async function create(input: CreateInput, signal?: AbortSignal): Promise<Employee> {
    const { cwd, task } = input
    if (typeof cwd !== 'string' || !isAbsolute(cwd) || !isDirectory(cwd)) throw new Error('Choose an existing workspace folder')
    if (typeof task !== 'string' || !task.trim()) throw new Error('Describe the task first')
    if (untrusted(cwd)) throw new Error('A digital employee cannot work in an untrusted workspace, because its tool calls are approved automatically')
    const text = task.trim()
    const name = text.split('\n')[0].slice(0, 40)
    const source = input.source ? checkSource(input.source) : undefined
    if (source && [...records.values()].some((r) => r.e.frontSessionId === source.sessionId || r.e.workerSessionId === source.sessionId)) {
      throw new Error('That session belongs to a digital employee')
    }
    // Copied before there is a record: a copy that fails leaves no employee.
    const copies = source && (await forkSource(cwd, source.sessionId, name, signal))
    const e: Employee = {
      ...blankEmployee(),
      id: randomUUID(),
      cwd,
      name,
      ...(source ? { source, frontSessionId: copies!.front, workerSessionId: copies!.worker } : {})
    }
    const rec = newRec(e, [], { ...blankInternal(), task: text }, {})
    // Neither copy is opened before the process that made them has exited.
    if (copies) rec.front.closing = rec.worker.closing = copies.closed
    records.set(e.id, rec)
    addEntry(rec, { id: randomUUID(), at: now(), role: 'user', text })
    if (source) say(rec, 'inherited', source.title)
    rec.front.queue.push(null)
    pumpFront(rec)
    return structuredClone(rec.e)
  }

  async function send(id: string, text: string): Promise<void> {
    const rec = get(id)
    if (typeof text !== 'string' || !text.trim()) throw new Error('The message is empty')
    addEntry(rec, { id: randomUUID(), at: now(), role: 'user', text: text.trim() })
    rec.front.queue.push(text.trim())
    save(rec)
    pumpFront(rec)
  }

  async function confirm(id: string, options: ConfirmOptions = {}): Promise<Employee> {
    const rec = get(id)
    const { e, internal } = rec
    if (!e.proposal) throw new Error('There is no task card to confirm')
    // A card that replaced the one on screen was not read.
    if (options.proposalRev !== undefined && options.proposalRev !== e.proposalRev) {
      throw new Error('The task card changed. Check it and confirm again.')
    }
    if (untrusted(e.cwd)) throw new Error('This workspace is untrusted, so a digital employee cannot work in it')
    const card: TaskCard = { ...e.proposal }
    if (typeof options.runNow === 'boolean') card.runNow = options.runNow
    if (typeof options.computerUse === 'boolean') card.computerUse = options.computerUse
    const { maxWakesPerDay, maxCreditsPerDay } = options
    if (maxWakesPerDay !== undefined) {
      if (!Number.isInteger(maxWakesPerDay) || maxWakesPerDay < 1) throw new Error('maxWakesPerDay must be a positive whole number')
      card.maxWakesPerDay = maxWakesPerDay
    }
    if (maxCreditsPerDay !== undefined) {
      if (!Number.isFinite(maxCreditsPerDay) || maxCreditsPerDay <= 0) throw new Error('maxCreditsPerDay must be a positive number')
      card.maxCreditsPerDay = maxCreditsPerDay
    }

    // A revision keeps what is still waiting, so nothing that arrived before it
    // is lost. A first card, or new work after the task ended, starts fresh.
    folderBack(rec)
    rec.unread = undefined
    const revived = e.phase === 'done' || e.phase === 'stopped'
    const live = e.phase === 'active' || e.phase === 'paused'
    const oldPaths = live && e.card?.trigger?.type === 'files' ? e.card.trigger.paths : undefined
    let run = rec.run?.cancel === 'stop' ? null : rec.run
    // A run that has not prompted yet starts over, set up for this card.
    const restarting = !!run && !run.prompted
    if (run && !run.prompted) {
      withdraw(rec, run)
      run = null
    }

    e.card = card
    e.proposal = undefined
    e.name = card.title
    // "Apply and resume" past a daily limit starts today's count over, as Resume does.
    if (atLimit(e)) e.today = { day: dayKey(now()), wakes: 0, credits: 0 }
    e.phase = 'active'
    e.pauseReason = e.question = e.result = e.error = e.waitingForComputer = undefined
    internal.failures = internal.scriptFailures = internal.continuations = 0
    internal.continueAt = internal.notBefore = undefined
    internal.watchTold = []
    if (revived) internal.interrupted = false
    // A running check script is left to finish: it may consume what it reports.
    if (!live || !rec.script) rec.checking?.abort()
    e.nextCheckAt = card.trigger ? now() + card.trigger.everySeconds * 1000 : undefined
    if (!live) {
      internal.pending = []
      internal.dropped = []
    }
    const problems: WatchProblem[] = []
    const snap = card.trigger?.type === 'files' ? watchSnapshot(rec, card.trigger.paths, problems) : {}
    if (oldPaths) carryOver(rec, oldPaths, card, snap, run)
    if (card.trigger?.type === 'files') {
      rec.baseline = snap
      saveBaseline(rec)
    } else {
      internal.pending = internal.pending.filter((r) => r !== FILES_CHANGED)
      e.watchProblems = undefined
    }
    say(rec, 'started', card.title)
    if (card.trigger?.type === 'files') noteWatch(rec, problems)

    if (run) {
      // A revision while working: the run carries on and hears about it, unless
      // computer control was taken away, which cannot wait for the run to end.
      const revoked = run.computer && !card.computerUse
      if (revoked) {
        run.cancel = 'restart'
        cancelNow(rec, run)
        e.run!.state = 'working'
      } else if (run.cancel === 'pause' && !run.cancelSent) {
        run.cancel = undefined
        e.run!.state = 'working'
      }
      relay(rec, revisionNote(card, revoked))
    } else {
      if (card.mode === 'once' || card.runNow) addPending(rec, 'task started')
      if (restarting || card.mode === 'once' || card.runNow) internal.urgent = true
    }
    // Files still waiting under the old card join the next round, not a later
    // one; a run start drops this when nothing differs.
    if (oldPaths && card.trigger?.type === 'files') addPending(rec, FILES_CHANGED)
    changed(rec)
    kick(rec)
    return structuredClone(e)
  }

  async function pause(id: string): Promise<Employee> {
    const rec = get(id)
    pauseRec(rec)
    return structuredClone(rec.e)
  }

  async function resume(id: string): Promise<Employee> {
    const rec = get(id)
    resumeRec(rec)
    return structuredClone(rec.e)
  }

  async function stop(id: string): Promise<Employee> {
    const rec = get(id)
    stopRec(rec)
    // The side chat runs tools too. Not part of stopRec: the chat itself stops
    // the task through that, and would cut off its own reply.
    cancelReply(rec)
    return structuredClone(rec.e)
  }

  /** Stops the side chat's reply; the task is not touched. */
  async function stopReply(id: string): Promise<void> {
    cancelReply(get(id))
  }

  /** Stops the employee and deletes its record. The kiro-cli sessions stay. */
  async function remove(id: string): Promise<void> {
    const rec = get(id)
    stopRec(rec)
    rec.removed = true
    records.delete(id)
    rec.checking?.abort()
    clearTimeout(rec.run?.killTimer)
    rec.run = null
    closeFront(rec)
    closeWorker(rec)
    void rec.worker.loader?.close()
    updateAwake()
    await Promise.all([rec.front.closing, rec.worker.closing])
    rmSync(dirOf(rec), { recursive: true, force: true })
    safe(() => deps.emit({ type: 'removed', id }))
  }

  return { init, shutdown, list, chat, transcript, create, send, confirm, pause, resume, stop, stopReply, remove, relocate }
}
