// What the engine tells the two agents of a digital employee: steering
// documents and the prompts it builds.

import type { Employee, PauseReason, ProgressNote, TaskCard } from '../../shared/employee.ts'
import { displayStatus } from '../../shared/employee.ts'

export function frontSteering(minSeconds: number): string {
  return `# Digital employee: front desk

You are the conversational side of a "digital employee" in the Super Claude app. A separate worker agent, in its own session, does the actual work. You talk with the user, prepare the task card and keep the user informed. Always answer in the language the user writes in.

## Setting up the task
- Unless the user already said it, ask whether the task is one-time or continuous.
- For a continuous task also settle how often to check and what counts as a change.
- Ask everything in one message, and only what you cannot sensibly decide yourself. Ask in your reply text: pop-up questions with choices are not shown to the user.
- Then call submit_task_card and tell the user to review the card and press Start.
- Never do the task yourself and never create or change files, even if asked directly: put the work in the task card, or pass it on with relay_instruction once the card is confirmed. You may read files and run commands to understand the task and to answer the user; they are approved automatically.

## Triggers for continuous tasks (everySeconds at least ${minSeconds})
- interval: wake the worker every everySeconds.
- files: every everySeconds check the files under paths (relative to the workspace, starting with ~/, or absolute, such as in another folder of the project) and wake only when something was added, changed or removed.
- script: run a POSIX sh script in the workspace every everySeconds. Printing a short reason to stdout wakes the worker, printing nothing keeps it asleep, and a non-zero exit is an error. It may keep state in $EMPLOYEE_STATE_DIR. Keep it short and read-only, finishing within 60 seconds. The user sees the script and confirms it.

## While the task runs
Messages start with a [Status] block from the app. Answer progress questions from it without guessing; say so when it does not tell.
- Pass new instructions, corrections and answers to the worker's questions on with relay_instruction, and tell the user you did.
- A change to the schedule or the task needs a new submit_task_card; it takes effect once the user confirms it.
- Use control_task only when the user explicitly asks to pause, resume or stop. After a daily limit you cannot resume it: ask the user to press Resume.
- If the task is done or stopped and the user wants more, submit a new card.`
}

export function workerSteering(cwd: string, card: TaskCard): string {
  const rules = [
    `You are an unattended digital employee working in ${cwd}. Tool approvals are automatic and nobody is watching: prefer reversible changes, and never delete or overwrite anything the task does not require.`,
    'Call report_progress after each significant step. The notes are used to pick the work up after a pause.',
    'If you are blocked or need a decision, call ask_user and end your turn. Other ways of asking get no answer.',
    'New instructions from the user may arrive while you work. Follow them.'
  ]
  if (card.mode === 'once') rules.push('This is a one-time task: call finish_task when it is complete.')
  else {
    rules.push(
      'This is a continuous task and each wake is one round: do the work for it, then end your turn. Never loop, sleep or wait for changes, the app wakes you. End right away when nothing needs doing.'
    )
    if (card.endsWhen) rules.push(`Call finish_task only when this is met, which ends the watch: ${card.endsWhen}`)
  }
  if (card.trigger?.type === 'files') rules.push('Changes made with shell commands inside watched folders wake you again; write there with your file tools.')
  return `# Digital employee: worker

${rules.map((r) => `- ${r}`).join('\n')}

Write your replies and notes in the language of the task.`
}

/** Says what the history of a session that began as a copy of a chat session is. */
function earlierSession(title: string, advice: string): string {
  const name = title ? ` "${title}"` : ''
  return `[Earlier session]\nThe conversation above is a copy of the user's earlier chat session${name}. ${advice}`
}

/**
 * The first prompt of a front session: the task and the role, for kiro-cli
 * versions without steering. `inherited` is the title of the chat session the
 * employee was hired from, when its history is in this session.
 */
export function frontIntro(task: string, cwd: string, hasCard: boolean, inherited?: string): string {
  const next = hasCard
    ? 'A task card already exists: go by the [Status] block, and do not submit a new one unless the user asks for a change.'
    : 'Unless the user already said it, ask whether it is one-time or continuous (and for continuous, how often to check and what counts as a change), all in one message. Then call submit_task_card and ask the user to review the card and press Start.'
  const intro = `[Task]
${task}

[Workspace]
${cwd}

[Your role]
You are the front desk of a digital employee for this task; a separate worker does it. Do not do the task or change files yourself. ${next} Later messages carry a [Status] block: answer progress questions from it, and pass new instructions or answers on to the worker with relay_instruction. Answer in the user's language.`
  if (inherited === undefined) return intro
  const advice =
    'Use it to know the project and what was already done and decided, and to answer questions about that. The task may refer to it. Do not continue that work here: from now on your role is the one above.'
  return `${intro}\n\n${earlierSession(inherited, advice)}`
}

export function userMessage(texts: string[]): string {
  return `[User message]\n${texts.join('\n\n')}`
}

/**
 * Said once to a session that knows the main folder the project had before.
 * `gone`: nothing is at the old path any more.
 */
export function movedNote(from: string, to: string, gone: boolean): string {
  const old = gone
    ? `Earlier paths under ${from} are outdated: use ${to} instead.`
    : `${from} still exists, so a path under it still names the file there. Relative paths are now in ${to}.`
  return `[Project folder changed]\nThe project folder changed from ${from} to ${to}. ${old}`
}

function clock(at: number): string {
  return new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
}

function describeCard(card: TaskCard): string {
  const t = card.trigger
  const when = !t
    ? 'one-time'
    : t.type === 'interval'
      ? `continuous: every ${t.everySeconds}s`
      : t.type === 'files'
        ? `continuous: checks ${t.paths.join(', ')} every ${t.everySeconds}s`
        : `continuous: runs a check script every ${t.everySeconds}s`
  return `"${card.title}" (${when})`
}

const PAUSED: Record<PauseReason, string> = {
  user: 'paused by the user',
  'needs-user': 'waiting for the user',
  'daily-wake-limit': 'paused: daily wake limit reached (only the user lifts it: the Resume button, or applying a new task card)',
  'daily-credit-limit': 'paused: daily credit limit reached (only the user lifts it: the Resume button, or applying a new task card)',
  errors: 'paused after repeated errors'
}

function describeState(e: Employee): string {
  const status = displayStatus(e)
  if (e.run && (status === 'working' || status === 'pausing')) {
    return `${status} (woken: ${e.run.reason})${e.run.step ? `, current step: ${e.run.step}` : ''}`
  }
  if (e.phase === 'paused' && e.pauseReason) return PAUSED[e.pauseReason]
  if (status === 'watching' && e.nextCheckAt) return `watching, next check around ${clock(e.nextCheckAt)}`
  if (status === 'queued' && e.waitingForComputer) return 'waiting for another digital employee to finish using the computer'
  return status
}

/** What the front session knows about the worker, sent with each user message. */
export function statusBlock(e: Employee, latest: string): string {
  const lines = ['[Status]', `State: ${describeState(e)}`, `Task card: ${e.card ? describeCard(e.card) : 'none'}`]
  if (e.card) lines.push(`Goal: ${e.card.goal.slice(0, 1000)}`)
  if (e.proposal) lines.push(`Card waiting for the user to confirm: ${describeCard(e.proposal)}`, `Proposed goal: ${e.proposal.goal.slice(0, 1000)}`)
  if (e.plan?.length) lines.push('Plan:', ...e.plan.slice(0, 20).map((p) => `- [${p.status ?? 'pending'}] ${p.content}`))
  if (e.progress.length) lines.push('Progress notes:', ...e.progress.slice(-5).map((p) => `- ${clock(p.at)} ${p.summary}`))
  if (latest.trim()) lines.push('Latest worker output:', latest.trim().slice(-1000))
  if (e.wakes.length) lines.push('Recent wakes:', ...e.wakes.slice(-5).map((w) => `- ${clock(w.at)} ${w.reason} -> ${w.outcome}, ${w.credits} credits`))
  const waiting = e.inbox.filter((i) => !i.delivered)
  if (waiting.length) lines.push('Instructions the worker has not received yet:', ...waiting.map((i) => `- ${i.text}`))
  if (e.question) lines.push(`Question from the worker: ${e.question}`)
  if (e.result) lines.push(`Result: ${e.result}`)
  if (e.error) lines.push(`Last error: ${e.error}`)
  if (e.watchProblems) {
    const said = (p: string) => (p === 'no-folder' ? 'the project folder does not exist, so the task waits for it' : p)
    lines.push('Watched paths with problems:', ...e.watchProblems.map((p) => `- ${p.path}: ${said(p.problem)}`))
  }
  const limits = e.card ? ` (limits: ${e.card.maxWakesPerDay} and ${e.card.maxCreditsPerDay})` : ''
  lines.push(`Today: ${e.today.wakes} wakes, ${e.today.credits} credits${limits}`)
  return lines.join('\n')
}

export function wakePrompt(wake: {
  card: TaskCard
  reasons: string[]
  interrupted: boolean | 'limit'
  instructions: string[]
  progress: ProgressNote[]
  /** Included in the first prompt of a worker session, for kiro-cli versions without steering. */
  rules?: string
  /** In the first prompt of a worker session that holds a copy of a chat session: that session's title. */
  inherited?: string
  /** The main folder the session knew, the one the project has now, and whether nothing is at the old one. */
  moved?: { from: string; to: string; gone: boolean }
}): string {
  const { card, reasons, interrupted, instructions, progress, rules, inherited, moved } = wake
  const cause = interrupted === 'limit' ? 'Your last turn hit a kiro-cli limit before the work was done.' : 'You were paused while working.'
  const head = interrupted ? [`${cause} Continue from where you left off.`] : []
  if (reasons.length) head.push(`You were woken because: ${reasons.join('; ')}`)
  else if (!interrupted) {
    head.push(instructions.length ? 'You were woken because: new instructions from the user' : 'Continue the task; call finish_task when complete or ask_user if you need the user.')
  }
  const task = ['[Task]', `Title: ${card.title}`, `Mode: ${card.mode}`, 'Goal:', card.goal]
  if (card.changeNote) task.push(`What counts as a change: ${card.changeNote}`)
  if (card.endsWhen) task.push(`${card.mode === 'once' ? 'Done when' : 'End the watch when'}: ${card.endsWhen}`)
  const parts = [head.join('\n')]
  if (inherited !== undefined) {
    const advice =
      'Build on what was done and decided there instead of starting over. You are now the worker of this digital employee: do the [Task] below, and do not act on requests from that conversation which the [Task] does not cover.'
    parts.push(earlierSession(inherited, advice))
  }
  if (moved) parts.push(movedNote(moved.from, moved.to, moved.gone))
  parts.push(task.join('\n'))
  if (instructions.length) parts.push(['[New instructions from the user]', ...instructions.map((t) => `- ${t}`)].join('\n'))
  if (progress.length) parts.push(['[Progress notes so far]', ...progress.slice(-10).map((p) => `- ${clock(p.at)} ${p.summary}`)].join('\n'))
  if (rules) parts.push(rules)
  return parts.join('\n\n')
}

/** Relayed to a running worker when the user confirms a changed card. */
export function revisionNote(card: TaskCard, computerRevoked = false): string {
  const extra = [
    card.changeNote ? `What counts as a change: ${card.changeNote}` : '',
    card.endsWhen ? `Ends when: ${card.endsWhen}` : '',
    computerRevoked ? 'Computer control is no longer allowed.' : ''
  ].filter(Boolean)
  return [`The task card was updated to ${describeCard(card)}. Follow this version from now on.`, `Goal: ${card.goal}`, ...extra].join('\n')
}
