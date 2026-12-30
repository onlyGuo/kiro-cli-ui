// Types and pure helpers for digital employees: long-running tasks that wake on
// a schedule and can be chatted with while they work. Used by the main process,
// its MCP server and the renderer, so nothing here touches Node or Electron.

export const MCP_SERVER_NAME = 'digital-employee'

export const DEFAULT_MAX_WAKES_PER_DAY = 50
export const DEFAULT_MAX_CREDITS_PER_DAY = 50
export const MAX_EVERY_SECONDS = 604_800

export type Trigger =
  | { type: 'interval'; everySeconds: number }
  | { type: 'files'; everySeconds: number; paths: string[] }
  | { type: 'script'; everySeconds: number; script: string }

export type TaskMode = 'once' | 'continuous'

export interface TaskCard {
  title: string
  goal: string
  mode: TaskMode
  /** Set for continuous tasks only. */
  trigger?: Trigger
  changeNote?: string
  /** once: done criteria. continuous: condition that ends the watch; empty means until stopped. */
  endsWhen?: string
  runNow: boolean
  computerUse: boolean
  maxWakesPerDay: number
  maxCreditsPerDay: number
}

export type Phase = 'intake' | 'active' | 'paused' | 'done' | 'stopped'
export type PauseReason = 'user' | 'needs-user' | 'daily-wake-limit' | 'daily-credit-limit' | 'errors'
export type RunState = 'starting' | 'working' | 'pausing'
/** 'restarted': cut off to carry on under a changed task card. 'cut-off': the turn hit a kiro-cli limit. */
export type WakeOutcome = 'running' | 'ok' | 'finished' | 'asked' | 'paused' | 'stopped' | 'restarted' | 'cut-off' | 'error'

/** A watched path the file trigger cannot see all of, which would look like no change. */
export interface WatchProblem {
  path: string
  /** 'no-folder': the project folder itself does not exist, so nothing is checked or run. */
  problem: 'missing' | 'unreadable' | 'too-large' | 'no-folder'
}

/** A message from the user for the worker, kept until a turn has handled it. */
export interface Instruction {
  id: string
  text: string
  at: number
  steerId?: string
  delivered?: boolean
}

export interface ProgressNote {
  at: number
  summary: string
}

export interface Wake {
  at: number
  reason: string
  outcome: WakeOutcome
  summary?: string
  credits: number
  ms?: number
}

export interface PlanStep {
  content: string
  status?: string
  priority?: string
}

/** The chat session an employee was hired from. */
export interface SourceSession {
  sessionId: string
  title: string
}

/** What the user gives to hire an employee. */
export interface CreateInput {
  cwd: string
  task: string
  /** A chat session of the workspace whose history the employee starts with. */
  source?: { sessionId: string; title?: string }
}

export interface Employee {
  id: string
  cwd: string
  name: string
  createdAt: number
  updatedAt: number
  /** Both of its sessions began as copies of this one. */
  source?: SourceSession
  phase: Phase
  pauseReason?: PauseReason
  card?: TaskCard
  /** A card waiting for the user to confirm it. */
  proposal?: TaskCard
  /** Counts the proposals, so that confirming names the one the user saw. */
  proposalRev: number
  frontSessionId?: string
  workerSessionId?: string
  run?: { state: RunState; since: number; reason: string; step?: string }
  /** The front session is answering the side chat. */
  replying: boolean
  question?: string
  result?: string
  error?: string
  nextCheckAt?: number
  watchProblems?: WatchProblem[]
  /** Due to run, but another employee is using the mouse and keyboard. */
  waitingForComputer?: boolean
  inbox: Instruction[]
  progress: ProgressNote[]
  wakes: Wake[]
  plan?: PlanStep[]
  today: { day: string; wakes: number; credits: number }
  totalCredits: number
}

export type SystemCode =
  | 'inherited'
  | 'relayed'
  | 'delivered'
  | 'proposal'
  | 'started'
  | 'paused'
  | 'resumed'
  | 'stopped'
  | 'interrupted'
  | 'finished'
  | 'question'
  | 'report'
  | 'limit'
  | 'error'
  | 'signin'
  | 'watch'
  | 'moved'
  | 'left-out'
  | 'old-path'

/**
 * A line in the side chat. System lines carry a code; their text is agent or
 * user text, an error message, or one of the fixed words 'daily-wake-limit',
 * 'daily-credit-limit', 'continuation-limit', 'cut-off', 'refusal',
 * 'not-running', 'untrusted' and 'resume-needs-button', which the UI
 * translates. For 'signin' it names what needs a sign-in; for 'watch' it is
 * '<problem>:<path>'; for 'inherited' it is the source session's title; for
 * 'interrupted' (a reply that was stopped) it is 'untrusted' when the workspace
 * losing its trust stopped it; for 'moved' (the project changed its main
 * folder) it is the new folder; for 'left-out' it is an extra folder of the
 * project that does not exist; for 'old-path' it is the old main folder, which
 * the check script still names.
 */
export type ChatEntry = { id: string; at: number } & (
  | { role: 'user'; text: string }
  | { role: 'employee'; text: string; streaming?: boolean }
  | { role: 'system'; code: SystemCode; text?: string }
)

export type EmployeeEvent =
  | { type: 'state'; employee: Employee }
  /** Insert or replace the entry with the same id. */
  | { type: 'chat'; id: string; entry: ChatEntry }
  /** The whole side chat, for a window that asked for it. */
  | { type: 'chat-reset'; id: string; entries: ChatEntry[] }
  /** ACP session updates of the worker; reset replaces what came before. */
  | { type: 'worker'; id: string; updates: unknown[]; reset?: boolean }
  | { type: 'removed'; id: string }

/** What the user decides when confirming a task card. */
export interface ConfirmOptions {
  /** Employee.proposalRev of the card the user saw. */
  proposalRev?: number
  runNow?: boolean
  computerUse?: boolean
  maxWakesPerDay?: number
  maxCreditsPerDay?: number
}

export type DisplayStatus = 'intake' | 'working' | 'pausing' | 'watching' | 'queued' | 'paused' | 'needs-you' | 'done' | 'stopped'

export function displayStatus(e: Employee): DisplayStatus {
  if (e.phase === 'intake' || e.phase === 'done' || e.phase === 'stopped') return e.phase
  if (e.run?.state === 'pausing') return 'pausing'
  if (e.phase === 'paused') return e.pauseReason === 'needs-user' ? 'needs-you' : 'paused'
  if (e.run) return 'working'
  return e.waitingForComputer || e.card?.mode === 'once' || e.inbox.some((i) => !i.delivered) ? 'queued' : 'watching'
}

export type ProposalCheck = { ok: true; card: TaskCard } | { ok: false; error: string }

function checkTrigger(input: unknown, minSeconds: number): Trigger | string {
  if (!input || typeof input !== 'object') return 'A continuous task needs a trigger.'
  const t = input as Record<string, unknown>
  const every = t.everySeconds
  if (typeof every !== 'number' || !Number.isInteger(every) || every < minSeconds || every > MAX_EVERY_SECONDS) {
    return `trigger.everySeconds must be a whole number from ${minSeconds} to ${MAX_EVERY_SECONDS}.`
  }
  if (t.type === 'interval') return { type: 'interval', everySeconds: every }
  if (t.type === 'files') {
    const paths = t.paths
    if (!Array.isArray(paths) || !paths.length || paths.length > 20 || !paths.every((p) => typeof p === 'string' && p.trim() && !p.includes('\0'))) {
      return 'trigger.paths must list 1 to 20 files or folders.'
    }
    return { type: 'files', everySeconds: every, paths: paths.map((p: string) => p.trim()) }
  }
  if (t.type === 'script') {
    const script = t.script
    if (typeof script !== 'string' || !script.trim() || script.length > 10_000 || script.includes('\0')) return 'trigger.script must be 1 to 10000 characters.'
    return { type: 'script', everySeconds: every, script }
  }
  return "trigger.type must be 'interval', 'files' or 'script'."
}

/**
 * Checks a task card proposed by the agent. Computer use and the daily limits
 * are the user's to set, so the agent's values for them are ignored.
 */
export function validateProposal(input: unknown, minSeconds: number): ProposalCheck {
  const fail = (error: string) => ({ ok: false as const, error })
  if (!input || typeof input !== 'object') return fail('The task card must be an object.')
  const a = input as Record<string, unknown>
  const title = typeof a.title === 'string' ? a.title.trim() : ''
  if (!title || title.length > 80) return fail('title must be 1 to 80 characters.')
  const goal = typeof a.goal === 'string' ? a.goal.trim() : ''
  if (!goal || goal.length > 20_000) return fail('goal must be 1 to 20000 characters.')
  const mode = a.mode
  if (mode !== 'once' && mode !== 'continuous') return fail("mode must be 'once' or 'continuous'.")
  let trigger: Trigger | undefined
  if (mode === 'continuous') {
    const t = checkTrigger(a.trigger, minSeconds)
    if (typeof t === 'string') return fail(t)
    trigger = t
  } else if (a.trigger != null) {
    return fail('A one-time task has no trigger: leave trigger out, or use mode continuous.')
  }
  const notes: { changeNote?: string; endsWhen?: string } = {}
  for (const key of ['changeNote', 'endsWhen'] as const) {
    const v = a[key]
    if (v == null) continue
    if (typeof v !== 'string' || v.length > 2000) return fail(`${key} must be text of at most 2000 characters.`)
    if (v.trim()) notes[key] = v.trim()
  }
  if (a.runNow != null && typeof a.runNow !== 'boolean') return fail('runNow must be true or false.')
  return {
    ok: true,
    card: {
      title,
      goal,
      mode,
      ...(trigger ? { trigger } : {}),
      ...notes,
      runNow: a.runNow !== false,
      computerUse: false,
      maxWakesPerDay: DEFAULT_MAX_WAKES_PER_DAY,
      maxCreditsPerDay: DEFAULT_MAX_CREDITS_PER_DAY
    }
  }
}
