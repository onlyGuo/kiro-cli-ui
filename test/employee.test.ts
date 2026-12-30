// The digital employee engine end to end: a real manager, the mock kiro-cli over
// stdio and the real MCP server, with timings shortened to milliseconds.

import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import type { SpawnAgent } from '../src/main/employee/agent.ts'
import { createEmployeeManager, type EmployeeManager, type EmployeeNotice, type Timing } from '../src/main/employee/manager.ts'
import { displayStatus, type Employee, type EmployeeEvent } from '../src/shared/employee.ts'
import type { ConnectOptions, Prefs, RpcResult } from '../src/shared/ipc.ts'

const ROOT = join(import.meta.dirname, '..')
const MOCK = join(ROOT, 'scripts', 'mock-kiro-cli.mjs')
const MCP = join(ROOT, 'src', 'main', 'employee-mcp.ts')
const LONG = { timeout: 60_000 }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function until(what: string, condition: () => unknown, ms = 15_000, every = 20) {
  const end = Date.now() + ms
  while (!condition()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await sleep(every)
  }
}

interface Sent {
  method: string
  params: any
}

function setup(t: { after: (fn: () => Promise<void>) => void }) {
  const base = mkdtempSync(join(tmpdir(), 'sc-employee-'))
  const ws = join(base, 'ws')
  const dir = join(base, 'employees')
  const mockStore = join(base, 'tmp')
  for (const d of [join(ws, 'inbox'), mockStore]) mkdirSync(d, { recursive: true })

  const processes = new Set<ChildProcess>()
  /** What each agent process was started with, in order. */
  const spawned: ConnectOptions[] = []
  const sent: Sent[] = []
  const answers: any[] = []
  const notices: EmployeeNotice[] = []
  const events: EmployeeEvent[] = []
  const managers: EmployeeManager[] = []
  const broken: { spawn: boolean; onSpawn?: () => void } = { spawn: false }
  const mockEnv: Record<string, string> = {}
  let awake = false

  // Frames JSON-RPC like AcpConnection does, without Electron.
  const spawnAgent: SpawnAgent = (opts, emit) => {
    if (broken.spawn) throw new Error('kiro-cli was not found')
    broken.onSpawn?.()
    spawned.push(opts)
    const connId = randomUUID()
    const child = spawn(process.execPath, [MOCK, 'acp', '--agent-engine=v3'], { cwd: opts.cwd, env: { ...process.env, TMPDIR: mockStore, ...mockEnv } })
    processes.add(child)
    let next = 1
    let closed = false
    const pending = new Map<number, (r: RpcResult) => void>()
    const gone: RpcResult = { ok: false, error: { code: -32099, message: 'kiro-cli acp exited' } }
    const write = (m: object) => closed || child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n')
    child.stdin.on('error', () => {})
    child.stderr.on('data', (d) => emit({ type: 'stderr', connId, text: String(d) }))
    createInterface({ input: child.stdout }).on('line', (line) => {
      const m = JSON.parse(line)
      if (m.id != null && !m.method) {
        pending.get(m.id)?.(m.error ? { ok: false, error: m.error } : { ok: true, result: m.result })
        pending.delete(m.id)
      } else if (m.id != null) emit({ type: 'request', connId, id: m.id, method: m.method, params: m.params })
      else emit({ type: 'notification', connId, method: m.method, params: m.params })
    })
    const exited = (code: number | null, signal: string | null) => {
      if (closed) return
      closed = true
      processes.delete(child)
      for (const done of pending.values()) done(gone)
      pending.clear()
      emit({ type: 'exit', connId, code, signal })
    }
    child.on('close', exited)
    // A working folder that is gone fails the spawn itself.
    child.on('error', () => exited(null, null))
    return {
      request(method, params, done) {
        if (closed) return done(gone)
        sent.push({ method, params })
        pending.set(next, done)
        write({ id: next++, method, params })
      },
      notify(method, params) {
        sent.push({ method, params })
        write({ method, params })
      },
      respond(id, result, error) {
        answers.push(result)
        write(error ? { id, error } : { id, result })
      },
      close() {
        child.stdin.end()
        setTimeout(() => child.kill(), 1500).unref()
      }
    }
  }

  const prefs: Prefs = {
    cliPath: null,
    language: 'en',
    theme: 'system',
    workspaces: [{ path: ws, name: 'ws', trust: 'trusted', lastOpened: 0, sandbox: 'on' }],
    approvalPreset: 'ask',
    sandbox: 'default',
    showThoughts: true,
    fontSize: 14,
    sendWith: 'enter',
    computerUse: true
  }

  function manager(timing: Partial<Timing> = {}, extra: { logCap?: number; listCap?: number } = {}) {
    const m = createEmployeeManager({
      dir,
      spawnAgent,
      mcpServer: (env) => ({ name: 'digital-employee', command: process.execPath, args: [MCP], env: Object.entries(env).map(([name, value]) => ({ name, value })) }),
      computerServer: () => ({ name: 'computer', command: process.execPath, args: [], env: [] }),
      prefs: () => prefs,
      notify: (n) => notices.push(n),
      emit: (e) => events.push(e),
      keepAwake: (on) => (awake = on),
      timing: { tickMs: 50, minSeconds: 1, settleMs: 100, continueDelayMs: 50, retryMs: 100, ...timing },
      ...extra
    })
    m.init()
    managers.push(m)
    return m
  }

  t.after(async () => {
    await Promise.all(managers.map((m) => m.shutdown()))
    for (const p of processes) p.kill('SIGKILL')
    rmSync(base, { recursive: true, force: true })
  })

  const current = (m: EmployeeManager, id: string) => m.list().find((e) => e.id === id)!
  /** Waits for the reply in the side chat that matches. */
  const reply = (m: EmployeeManager, id: string, pattern: RegExp) =>
    until(`reply ${pattern}`, () => m.chat(id).some((c) => c.role === 'employee' && !c.streaming && pattern.test(c.text)))
  /** Creates an employee, waits for its task card and confirms it. */
  const start = async (m: EmployeeManager, task: string, options = {}) => {
    const { id } = await m.create({ cwd: ws, task })
    await until('task card', () => current(m, id).proposal && !current(m, id).replying)
    await m.confirm(id, options)
    return id
  }
  const workerPrompts = (e: Employee) => prompts(e.workerSessionId)
  const file = (name: string, text = 'data') => writeFileSync(join(ws, name), text)
  /** Where the mock kiro-cli keeps a session. */
  const sessionFile = (id: string) => join(mockStore, 'super-claude-mock', 'sessions', `${id}.json`)
  const stored = (id: string) => JSON.parse(readFileSync(sessionFile(id), 'utf8'))
  /** Saves a chat session, left in plan mode, the way a chat tab would have. */
  const chatSession = (id: string, ...messages: string[]) => {
    mkdirSync(join(mockStore, 'super-claude-mock', 'sessions'), { recursive: true })
    const history = messages.map((text, i) => ({ role: i % 2 ? 'agent' : 'user', text, messageId: `${id}-${i}` }))
    writeFileSync(sessionFile(id), JSON.stringify({ cwd: ws, title: 'Chat', history, model: 'auto', effort: 'medium', mode: 'plan', ctx: 3, opts: {} }))
    return sessionFile(id)
  }
  const prompts = (sessionId: string | undefined) =>
    sent.filter((s) => s.method === 'session/prompt' && s.params.sessionId === sessionId).map((s) => s.params.prompt[0].text as string)
  /** Proposes a card the way the MCP server records one, and has the side chat pick it up. */
  const propose = async (m: EmployeeManager, id: string, card: object) => {
    const rev = current(m, id).proposalRev
    const outbox = join(dir, id, 'outbox-front')
    mkdirSync(outbox, { recursive: true })
    const args = { title: 'Revised', goal: 'watch', mode: 'continuous', ...card }
    writeFileSync(join(outbox, `${randomUUID()}.json`), JSON.stringify({ tool: 'submit_task_card', args }))
    await m.send(id, 'how is it going?')
    await until('revised card', () => current(m, id).proposalRev > rev && !current(m, id).replying)
  }

  /** MCP servers of each worker session opened, in order. */
  const workerServers = () =>
    sent
      .filter((x) => /^session\/(new|load)$/.test(x.method) && x.params.mcpServers?.[0]?.env.some((v: any) => v.value === 'worker'))
      .map((x) => x.params.mcpServers.map((y: any) => y.name))

  return { ws, dir, mockStore, manager, start, current, reply, prompts, workerPrompts, workerServers, file, sessionFile, stored, chatSession, propose, processes, spawned, sent, answers, notices, events, broken, mockEnv, prefs, awake: () => awake }
}

const workerText = (log: unknown[]) =>
  (log as any[])
    .filter((u) => u.sessionUpdate === 'agent_message_chunk')
    .map((u) => u.content.text)
    .join('')

const files = (everySeconds: number, ...paths: string[]) => ({ trigger: { type: 'files', everySeconds, paths } })
const script = (command: string) => ({ trigger: { type: 'script', everySeconds: 1, script: command } })

/** inbox/f001.txt and so on, for batches larger than one prompt. */
const batch = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `inbox/f${String(from + i).padStart(3, '0')}.txt`)
/** The wake reasons in a worker prompt, and the batch files they name. */
const woken = (prompt: string) => /^You were woken because: (.*)$/m.exec(prompt)?.[1] ?? ''
const named = (prompt: string) => woken(prompt).match(/inbox\/f\d+\.txt/g) ?? []

/** Renames the workspace folder and moves its employees, as choosing a new main folder does. */
function moveProject(s: ReturnType<typeof setup>, m: EmployeeManager, to: string) {
  const from = s.prefs.workspaces[0].path
  renameSync(from, to)
  s.prefs.workspaces[0].path = to
  m.relocate(from, to)
}

const movedNote = (from: string, to: string) => `[Project folder changed]\nThe project folder changed from ${from} to ${to}.`

test('intake asks first; after Start a new file wakes the worker once', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const { id } = await m.create({ cwd: s.ws, task: 'Watch the inbox folder and WRITE_REPORT about new files' })
  const get = () => s.current(m, id)
  await s.reply(m, id, /one-time task or a continuous one\?/)
  assert.equal(get().phase, 'intake')
  assert.equal(get().proposal, undefined)

  await m.send(id, 'continuous, every 1')
  await until('task card', () => get().proposal && !get().replying)
  assert.deepEqual(get().proposal!.trigger, { type: 'files', everySeconds: 1, paths: ['inbox'] })
  assert.equal(get().proposal!.computerUse, false)
  assert.ok(m.chat(id).some((c) => c.role === 'system' && c.code === 'proposal'))
  await sleep(1200)
  assert.equal(get().wakes.length, 0, 'nothing runs before Start')

  await m.confirm(id, { runNow: false })
  assert.equal(displayStatus(get()), 'watching')
  await sleep(1200)
  assert.equal(get().wakes.length, 0, 'no change, no wake')

  s.file('inbox/a.txt')
  await until('first wake', () => get().wakes[0]?.outcome === 'ok')
  assert.equal(get().wakes[0].reason, 'files changed: added inbox/a.txt')
  assert.equal(get().wakes[0].credits, 0.42)
  assert.ok(get().totalCredits > 0.42, 'the side chat costs credits too')
  assert.equal(get().progress[0].summary, 'Started: files changed: added inbox/a.txt')
  assert.ok(existsSync(join(s.ws, 'inbox', 'report.md')))
  assert.equal(s.awake(), false)
  assert.match(workerText(await m.transcript(id)), /Approval: accept\./)
  assert.ok(s.answers.every((a) => !/always/.test(a?.outcome?.optionId ?? '')))

  await sleep(2500)
  assert.equal(get().wakes.length, 1, "the worker's own report does not wake it again")

  // The two sessions get their own policy, steering and tools.
  const opened = s.sent.filter((x) => x.method === 'session/new').map((x) => x.params)
  assert.equal(opened.length, 2)
  assert.deepEqual(opened[0]._meta.kiro.policyPreset, ['read-workspace', 'read-only-shell'])
  assert.equal(opened[0]._meta.kiro.steering[0].name, 'digital-employee-front')
  assert.deepEqual(opened[1]._meta.kiro.policyPreset, ['allow-all'])
  assert.equal(opened[1]._meta.kiro.steering[0].name, 'digital-employee-worker')
  assert.equal(opened[1]._meta.kiro.localSandbox, true)
  assert.deepEqual(opened[1].mcpServers.map((x: any) => x.name), ['digital-employee'], 'no computer use unless the user allows it')
  assert.ok(s.sent.some((x) => x.method === 'session/set_config_option' && x.params.configId === 'autopilot' && x.params.value === 'on'))

  // Paused while idle: changes wait, and are handled after resume.
  await m.pause(id)
  s.file('inbox/b.txt')
  await sleep(1500)
  assert.equal(get().wakes.length, 1)
  assert.equal(displayStatus(get()), 'paused')
  await m.resume(id)
  await until('wake after resume', () => get().wakes[1]?.outcome === 'ok')
  assert.equal(get().wakes[1].reason, 'files changed: added inbox/b.txt')
  assert.ok(s.events.some((e) => e.type === 'worker' && e.reset !== true && e.updates.length))
})

test('pause waits for the current step; resume finishes and gets the reason again', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'continuous every 1: SLOW summary of the inbox', { runNow: false })
  const get = () => s.current(m, id)
  s.file('inbox/a.txt')
  await until('a step in flight', () => get().run?.step === 'Slow step 1')
  assert.equal(s.awake(), true)

  await m.pause(id)
  assert.equal(get().phase, 'paused')
  assert.equal(displayStatus(get()), 'pausing')
  assert.ok(!s.sent.some((x) => x.method === 'session/cancel'), 'the step is finished first')
  await until('paused', () => !get().run)
  assert.equal(get().wakes[0].outcome, 'paused')
  assert.ok(s.sent.some((x) => x.method === 'session/cancel'))
  const log = (await m.transcript(id)) as any[]
  const steps = log.filter((u) => u.sessionUpdate === 'tool_call' && u.title.startsWith('Slow step'))
  assert.equal(steps.length, 1)
  assert.ok(log.some((u) => u.sessionUpdate === 'tool_call_update' && u.toolCallId === steps[0].toolCallId && u.status === 'completed'))
  assert.equal(log.at(-1).sessionUpdate, 'sc_turn_end')

  await m.resume(id)
  await until('finished round', () => get().wakes[1]?.outcome === 'ok')
  assert.equal(get().wakes[1].reason, 'files changed: added inbox/a.txt')
  const prompt = s.workerPrompts(get()).at(-1)!
  assert.match(prompt, /^You were paused while working\. Continue from where you left off\./)
  assert.match(prompt, /You were woken because: files changed: added inbox\/a\.txt/)

  // A second pause does not wait for the step.
  s.file('inbox/b.txt')
  await until('a step in flight', () => get().run?.step === 'Slow step 1')
  const cancels = () => s.sent.filter((x) => x.method === 'session/cancel').length
  const before = cancels()
  await m.pause(id)
  await m.pause(id)
  assert.equal(cancels(), before + 1)
  await until('paused', () => !get().run)
})

test('the side chat answers while the worker runs, and new instructions are steered in', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'continuous every 60: SLOW check of the inbox')
  const get = () => s.current(m, id)
  await until('a step in flight', () => get().run?.step === 'Slow step 1')

  await m.send(id, 'How is it going?')
  await s.reply(m, id, /State: working \(woken: task started\)/)
  assert.ok(get().run, 'answered while the worker is still running')

  await m.send(id, 'also check the totals')
  await until('delivered', () => m.chat(id).some((c) => c.role === 'system' && c.code === 'delivered' && c.text === 'also check the totals'))
  assert.ok(m.chat(id).some((c) => c.role === 'system' && c.code === 'relayed'))
  assert.ok(get().run, 'delivered during the turn')
  assert.ok(s.sent.some((x) => x.method === '_session/steer' && x.params.message === 'also check the totals'))
  await until('round done', () => get().wakes[0].outcome === 'ok')
  assert.deepEqual(get().inbox, [])
  assert.match(workerText(await m.transcript(id)), /Instructions: also check the totals\./)

  // The front session can pause the task when asked.
  await m.send(id, 'please pause')
  await until('paused', () => get().phase === 'paused')
  assert.equal(get().pauseReason, 'user')

  // Told something while idle and paused: resume runs for it, not as a continuation.
  await m.send(id, 'also count the files')
  await until('kept for later', () => get().inbox.length === 1 && !get().replying)
  await m.resume(id)
  await until('next round', () => get().wakes[1]?.outcome === 'ok')
  assert.equal(get().wakes[1].reason, 'new instructions')
  assert.doesNotMatch(s.workerPrompts(get()).at(-1)!, /You were paused while working/)
  assert.match(s.workerPrompts(get()).at(-1)!, /- also count the files/)
})

test('the side chat runs commands without asking, except what safety checks flag, and only reads once untrusted', LONG, async (t) => {
  const s = setup(t)
  // No scheduler tick in this test: it would stop the reply below on the
  // withdrawn trust, and here the check made for each request is what is tested.
  const m = s.manager({ tickMs: 600_000 })
  const { id } = await m.create({ cwd: s.ws, task: 'one-time: tidy the notes' })
  const get = () => s.current(m, id)
  const answered = (pattern: RegExp) => m.chat(id).filter((c) => c.role === 'employee' && !c.streaming && pattern.test(c.text)).length
  const tell = async (text: string, answer: RegExp) => {
    const before = answered(answer)
    await m.send(id, text)
    await until(`answer ${answer}`, () => answered(answer) > before && !get().replying)
  }
  await until('task card', () => get().proposal && !get().replying)
  await tell('RUN_SHELL', /^Shell: accept\.$/)
  await tell('DELETE_HOME', /^Shell: reject\. Reason: The user was not asked: the Super Claude app refused .* safety check/)

  // Trust withdrawn while a reply is being written already counts.
  const refused = /^Shell: reject\. Reason: The user was not asked: .* untrusted/
  await m.send(id, 'RUN_SHELL')
  s.prefs.workspaces[0].trust = 'untrusted'
  await until('refused', () => answered(refused) === 1 && !get().replying)
  assert.equal(s.spawned.length, 1, 'answered by the process started while trusted')
  // The next reply comes from a process started as untrusted.
  await tell('RUN_SHELL', refused)
  assert.deepEqual(s.spawned.map((o) => o.trust), ['trusted', 'untrusted'])
})

test('a side-chat reply can be stopped, and nothing more is approved for it', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager({ cancelGraceMs: 1500 })
  const { id } = await m.create({ cwd: s.ws, task: 'one-time: tidy the notes' })
  const get = () => s.current(m, id)
  const lines = (code: string) => m.chat(id).filter((c) => c.role === 'system' && c.code === code).length
  const replies = (pattern: RegExp) => m.chat(id).filter((c) => c.role === 'employee' && !c.streaming && pattern.test(c.text)).length
  const picks = (from: number) => s.answers.slice(from).map((a) => a.outcome.optionId ?? a.outcome.outcome)

  // Stopped while its session is still opening: the model is not asked.
  await m.stopReply(id)
  await until('stopped', () => !get().replying)
  assert.ok(!s.sent.some((x) => x.method === 'session/prompt'))
  await m.send(id, 'go on')
  await s.reply(m, id, /one-time task or a continuous one\?/)
  assert.match(s.prompts(get().frontSessionId)[0], /^\[Task\]\none-time: tidy the notes/)

  let from = s.answers.length
  await m.send(id, 'LONG_REPLY')
  await until('commands to run', () => picks(from).length >= 2)
  assert.deepEqual([...new Set(picks(from))], ['accept'])
  // A message sent meanwhile is answered once the reply is stopped.
  await m.send(id, 'also check the dates')
  const spawned = s.spawned.length
  await m.stopReply(id)
  assert.deepEqual(s.sent.filter((x) => x.method === 'session/cancel').map((x) => x.params), [{ sessionId: get().frontSessionId }])
  await until('the next reply', () => replies(/passed that on/) === 1 && !get().replying)
  assert.equal(s.spawned.length, spawned, 'the turn ended by itself')
  assert.equal(replies(/^Working on it\. $/), 1)
  assert.equal(lines('interrupted'), 2)

  // One that does not heed the cancel gets nothing more approved and is closed.
  from = s.answers.length
  await m.send(id, 'DEAF_REPLY')
  await until('commands to run', () => picks(from).includes('accept'))
  from = s.answers.length
  await m.stopReply(id)
  await until('closed', () => !get().replying)
  assert.ok(picks(from).length > 1)
  assert.deepEqual([...new Set(picks(from))], ['cancelled'])
  await m.send(id, 'also check the times')
  await until('the next reply', () => replies(/passed that on/) === 2 && !get().replying)
  assert.equal(s.spawned.length, spawned + 1)
  assert.equal(lines('error'), 0)
})

test('Stop and a withdrawn trust end the side-chat reply too', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const hire = () => s.start(m, 'continuous every 1: keep the notes tidy', { runNow: false })
  const id = await hire()
  const get = () => s.current(m, id)
  const stoppedReplies = () => m.chat(id).flatMap((c) => (c.role === 'system' && c.code === 'interrupted' ? [c.text] : []))
  const writing = () => m.chat(id).some((c) => c.role === 'employee' && c.streaming)

  await m.send(id, 'LONG_REPLY')
  await until('a reply under way', writing)
  await m.stop(id)
  await until('ended', () => !get().replying)
  assert.equal(get().phase, 'stopped')
  assert.deepEqual(stoppedReplies(), [undefined])

  // The side chat of a stopped task still works.
  await m.send(id, 'LONG_REPLY')
  await until('a reply under way', writing)
  s.prefs.workspaces[0].trust = 'untrusted'
  await until('ended', () => !get().replying)
  assert.deepEqual(stoppedReplies(), [undefined, 'untrusted'])
  assert.equal(s.sent.filter((x) => x.method === 'session/cancel').length, 2)

  // Asked in the chat to stop the task, it gets to finish its own answer.
  s.prefs.workspaces[0].trust = 'trusted'
  const other = await hire()
  await m.send(other, 'please stop now')
  await s.reply(m, other, /I stopped the task\./)
  assert.equal(s.current(m, other).phase, 'stopped')
  assert.ok(!m.chat(other).some((c) => c.role === 'system' && c.code === 'interrupted'))
})

test('a one-time task ends with finish_task and then needs a new card', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'one-time: tidy the notes')
  const get = () => s.current(m, id)
  await until('done', () => get().phase === 'done')
  assert.equal(get().result, 'Handled: task started')
  assert.equal(get().wakes[0].outcome, 'finished')
  assert.equal(displayStatus(get()), 'done')
  assert.ok(s.notices.some((n) => n.kind === 'finished' && n.text === 'Handled: task started'))

  await m.send(id, 'also add a header')
  await until('refused', () => m.chat(id).some((c) => c.role === 'system' && c.code === 'error' && c.text === 'not-running'))
  assert.equal(get().inbox.length, 0)
})

test('a question pauses the task until the relayed answer resumes it', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'one-time: ASK_USER and write the report')
  const get = () => s.current(m, id)
  await until('question', () => displayStatus(get()) === 'needs-you')
  assert.equal(get().question, 'Which color should the report use?')
  assert.equal(get().wakes[0].outcome, 'asked')
  assert.ok(s.notices.some((n) => n.kind === 'question'))

  await m.send(id, 'also the answer is blue')
  await until('done', () => get().phase === 'done')
  assert.equal(get().question, undefined)
  assert.match(s.workerPrompts(get()).at(-1)!, /\[New instructions from the user\]\n- also the answer is blue/)
})

test('daily wake and credit limits pause until the user resumes; employees run side by side', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'continuous every 1: watch the inbox', { runNow: false, maxWakesPerDay: 1 })
  // The intake turn already cost 0.42 of this one's 0.5 credits.
  const other = await s.start(m, 'continuous every 1: watch the inbox too', { runNow: false, maxCreditsPerDay: 0.5 })
  const get = () => s.current(m, id)
  const second = () => s.current(m, other)
  s.file('inbox/a.txt')
  await until('first wakes', () => get().wakes[0]?.outcome === 'ok' && second().wakes[0]?.outcome === 'ok')
  s.file('inbox/b.txt')
  await until('limits', () => get().pauseReason === 'daily-wake-limit' && second().pauseReason === 'daily-credit-limit')
  assert.equal(get().wakes.length, 1)
  assert.equal(second().wakes.length, 1)
  assert.ok(s.notices.some((n) => n.kind === 'limit' && n.text === 'daily-wake-limit'))
  assert.ok(m.chat(id).some((c) => c.role === 'system' && c.code === 'limit'))

  await m.resume(id)
  await until('second wake', () => get().wakes[1]?.outcome === 'ok')
  assert.equal(get().today.wakes, 1)
  assert.doesNotMatch(s.workerPrompts(get()).at(-1)!, /You were paused while working/)
  assert.equal(second().phase, 'paused')
})

test('an unfinished one-time task continues, then asks after too many rounds', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager({ maxContinuations: 2 })
  const id = await s.start(m, 'one-time: NO_FINISH sort the files')
  const get = () => s.current(m, id)
  await until('gives up', () => get().pauseReason === 'needs-user')
  assert.equal(get().wakes.length, 3)
  assert.equal(get().wakes[1].reason, 'continuing the task')
  assert.match(s.workerPrompts(get()).at(-1)!, /^Continue the task; call finish_task when complete/)
  assert.ok(m.chat(id).some((c) => c.role === 'system' && c.code === 'limit' && c.text === 'continuation-limit'))
  await m.resume(id)
  await until('another round', () => get().wakes.length === 4)
})

test('the side chat reopens its session after idling; an instruction wakes an idle employee', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager({ frontIdleMs: 100 })
  const id = await s.start(m, 'continuous every 60: watch the inbox', { runNow: false })
  const get = () => s.current(m, id)
  const replies = () => m.chat(id).filter((c) => c.role === 'employee').length
  await sleep(500)
  const before = replies()
  await m.send(id, 'tell the worker to count lines')
  await until('round', () => get().wakes[0]?.outcome === 'ok')
  await s.reply(m, id, /passed that on/)
  assert.ok(s.sent.some((x) => x.method === 'session/load' && x.params.sessionId === get().frontSessionId))
  assert.equal(replies(), before + 1, 'replayed history stays out of the chat')
  assert.equal(get().wakes[0].reason, 'new instructions')
  assert.match(s.workerPrompts(get())[0], /- tell the worker to count lines/)
  assert.deepEqual(get().inbox, [])
})

test('a lost worker session is replaced and briefed again', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'continuous every 1: watch the inbox', { runNow: false })
  const get = () => s.current(m, id)
  const rules = /# Digital employee: worker/
  s.file('inbox/a.txt')
  await until('first wake', () => get().wakes[0]?.outcome === 'ok')
  s.file('inbox/b.txt')
  await until('second wake', () => get().wakes[1]?.outcome === 'ok')
  assert.match(s.workerPrompts(get())[0], rules)
  assert.doesNotMatch(s.workerPrompts(get())[1], rules)

  const lost = get().workerSessionId!
  const stored = (id: string) => join(s.mockStore, 'super-claude-mock', 'sessions', `${id}.json`)
  rmSync(stored(lost))
  s.file('inbox/c.txt')
  await until('third wake', () => get().wakes[2]?.outcome === 'ok')
  assert.notEqual(get().workerSessionId, lost)
  assert.match(s.workerPrompts(get()).at(-1)!, rules)
  assert.match(s.workerPrompts(get()).at(-1)!, /\[Progress notes so far\]/)
  const log = (await m.transcript(id)) as any[]
  assert.equal(log.filter((u) => u.sessionUpdate === 'user_message_chunk').length, 1, 'the old session is gone from the log')

  // kiro-cli 3.13 instead loads a deleted session as an empty one.
  const emptied = get().workerSessionId!
  writeFileSync(stored(emptied), JSON.stringify({ ...JSON.parse(readFileSync(stored(emptied), 'utf8')), history: [] }))
  s.file('inbox/d.txt')
  await until('fourth wake', () => get().wakes[3]?.outcome === 'ok')
  assert.equal(get().workerSessionId, emptied)
  assert.match(s.workerPrompts(get()).at(-1)!, rules)
})

test('an employee hired from a chat session starts with copies of it and leaves it alone', LONG, async (t) => {
  const s = setup(t)
  const m1 = s.manager()
  const source = s.chatSession('sess-chat', 'Split the parser in two', 'Done: lexer.ts and parser.ts.')
  const before = readFileSync(source, 'utf8')
  const task = 'continuous every 1: keep the parser tidy'
  const { id } = await m1.create({ cwd: s.ws, task, source: { sessionId: 'sess-chat', title: ' Parser \n work ' } })
  const get = () => s.current(m1, id)
  assert.deepEqual(get().source, { sessionId: 'sess-chat', title: 'Parser work' })
  assert.deepEqual(m1.chat(id).map((c) => (c.role === 'system' ? `${c.code}: ${c.text}` : c.role)), ['user', 'inherited: Parser work'])

  // One copy for each of its two sessions.
  const params = { sessionId: 'sess-chat', cwd: s.ws, mcpServers: [], _meta: { kiro: { modeId: 'vibe', title: get().name } } }
  assert.deepEqual(s.sent.filter((x) => x.method === 'session/fork').map((x) => x.params), [params, params])
  const front = get().frontSessionId!
  const worker = get().workerSessionId!
  assert.equal(new Set([front, worker, 'sess-chat']).size, 3)

  await until('task card', () => get().proposal && !get().replying)
  // The work session holds the copied history before the first wake.
  assert.match(workerText(await m1.transcript(id)), /Done: lexer\.ts and parser\.ts\./)
  await m1.confirm(id, { runNow: false })
  s.file('inbox/a.txt')
  await until('first wake', () => get().wakes[0]?.outcome === 'ok')
  s.file('inbox/b.txt')
  await until('second wake', () => get().wakes[1]?.outcome === 'ok')
  await m1.send(id, 'how is it going?')
  await s.reply(m1, id, /Here is where things stand/)

  for (const copy of [front, worker]) {
    const session = s.stored(copy)
    assert.deepEqual(session.history.slice(0, 2).map((h: any) => h.text), ['Split the parser in two', 'Done: lexer.ts and parser.ts.'])
    assert.equal(session.mode, 'vibe', 'not left in the plan mode of the source')
  }
  // The history is explained once to each session, and does not show in the side chat.
  const note = /\[Earlier session\]\nThe conversation above is a copy of the user's earlier chat session "Parser work"\./
  for (const prompts of [s.prompts(front), s.prompts(worker)]) {
    assert.equal(prompts.length, 2)
    assert.match(prompts[0], note)
    assert.doesNotMatch(prompts[1], /\[Earlier session\]/)
  }
  assert.ok(!m1.chat(id).some((c) => c.role !== 'system' && /parser\.ts/.test(c.text)))
  assert.deepEqual(s.sent.filter((x) => x.params?.sessionId === 'sess-chat').map((x) => x.method), ['session/fork', 'session/fork'])
  assert.equal(readFileSync(source, 'utf8'), before)

  await m1.shutdown()
  const m2 = s.manager()
  assert.deepEqual(s.current(m2, id).source, { sessionId: 'sess-chat', title: 'Parser work' })
  await assert.rejects(m2.create({ cwd: s.ws, task: 'x', source: { sessionId: front } }), { message: 'That session belongs to a digital employee' })

  // A copy that is gone by the first wake is not said to hold the history.
  const second = (await m2.create({ cwd: s.ws, task: 'one-time: tidy up', source: { sessionId: 'sess-chat' } })).id
  await until('task card', () => s.current(m2, second).proposal && !s.current(m2, second).replying)
  rmSync(s.sessionFile(s.current(m2, second).workerSessionId!))
  await m2.confirm(second)
  await until('done', () => s.current(m2, second).phase === 'done')
  const [prompt] = s.workerPrompts(s.current(m2, second))
  assert.match(prompt, /# Digital employee: worker/)
  assert.doesNotMatch(prompt, /\[Earlier session\]/)
})

test('a session that cannot be copied hires nobody', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  s.chatSession('sess-empty')
  s.chatSession('sess-chat', 'hi', 'hello')
  const hire = (sessionId: string) => m.create({ cwd: s.ws, task: 'one-time: tidy', source: { sessionId } })
  await assert.rejects(hire('sess-empty'), { message: 'That session has no messages to inherit yet' })
  await assert.rejects(hire('sess-gone'), { message: 'That session no longer exists' })
  await assert.rejects(hire(''), { message: 'Invalid session to continue from' })
  s.mockEnv.MOCK_NO_FORK = '1'
  await assert.rejects(hire('sess-chat'), /cannot copy sessions/)
  delete s.mockEnv.MOCK_NO_FORK
  s.broken.spawn = true
  await assert.rejects(hire('sess-chat'), { message: 'Could not copy the session: kiro-cli was not found' })

  assert.deepEqual(m.list(), [])
  assert.deepEqual(readdirSync(s.dir), [])
  assert.equal(s.processes.size, 0, 'the copying processes have exited')
  assert.ok(!s.sent.some((x) => x.method === 'session/new' || x.method === 'session/prompt'))
})

test('a copy that fails halfway, is cancelled or takes too long leaves nothing behind', LONG, async (t) => {
  const s = setup(t)
  const source = s.chatSession('sess-chat', 'hi', 'hello')
  const before = readFileSync(source, 'utf8')
  const m = s.manager()
  // Cancel ends this one's hung copy long before its time is up.
  const cancels = s.manager({ cancelGraceMs: 500 })
  const quick = s.manager({ copyTimeoutMs: 2000 })
  const sentCount = (method: string) => s.sent.filter((x) => x.method === method).length
  const hire = (manager: EmployeeManager, signal?: AbortSignal) =>
    manager.create({ cwd: s.ws, task: 'one-time: tidy', source: { sessionId: 'sess-chat' } }, signal)
  /** Cancels a hire once both copies have been asked for. */
  const cancelled = async (manager: EmployeeManager) => {
    const abort = new AbortController()
    const forks = sentCount('session/fork')
    const hiring = hire(manager, abort.signal)
    await until('the second copy', () => sentCount('session/fork') === forks + 2)
    const at = Date.now()
    abort.abort()
    await assert.rejects(hiring, { name: 'AbortError' })
    assert.ok(Date.now() - at < 10_000)
  }
  const nothingLeft = () => {
    assert.deepEqual(readdirSync(dirname(source)), ['sess-chat.json'])
    assert.deepEqual(readdirSync(s.dir), [])
    assert.equal(s.processes.size, 0)
  }

  await assert.rejects(hire(m, AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(s.spawned.length, 0)

  s.mockEnv.MOCK_SECOND_FORK = 'fail'
  await assert.rejects(hire(m), { message: 'Could not copy the session: No space left on device' })
  nothingLeft()
  assert.equal(sentCount('session/delete'), 1)

  // The second copy is made after Cancel: it goes too.
  s.mockEnv.MOCK_SECOND_FORK = 'slow'
  await cancelled(m)
  nothingLeft()
  assert.equal(sentCount('session/delete'), 3)

  s.mockEnv.MOCK_SECOND_FORK = 'hang'
  await cancelled(cancels)
  nothingLeft()
  await assert.rejects(hire(quick), { message: 'Copying the session took too long' })
  nothingLeft()
  assert.equal(readFileSync(source, 'utf8'), before)

  // Quitting while it copies hires nobody.
  const forks = sentCount('session/fork')
  const quitting = assert.rejects(hire(m), /Could not copy the session/)
  await until('the second copy', () => sentCount('session/fork') === forks + 2)
  await m.shutdown()
  await quitting
  assert.deepEqual(readdirSync(s.dir), [])
  assert.equal(s.processes.size, 0)
  assert.equal(sentCount('session/new') + sentCount('session/prompt'), 0)
})

test('a revised card reaches the running worker and keeps the user’s settings', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'continuous every 60: SLOW check of the inbox', { computerUse: true })
  const get = () => s.current(m, id)
  await until('a step in flight', () => get().run?.step === 'Slow step 1')
  const worker = s.sent.filter((x) => x.method === 'session/new')[1].params
  assert.deepEqual(worker.mcpServers.map((x: any) => x.name), ['digital-employee', 'computer'])
  await m.send(id, 'continuous every 30')
  await until('revised card', () => get().proposal && !get().replying)
  assert.equal(get().proposal!.computerUse, true)
  await m.confirm(id)
  assert.deepEqual(get().card!.trigger, { type: 'files', everySeconds: 30, paths: ['inbox'] })
  await until('round done', () => get().wakes[0]?.outcome === 'ok')
  assert.equal(get().wakes.length, 1)
  assert.match(workerText(await m.transcript(id)), /Instructions: The task card was updated/)
})

test('changes made while paused survive a new schedule for the same files', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'continuous every 1: watch the inbox', { runNow: false })
  const get = () => s.current(m, id)
  await m.pause(id)
  s.file('inbox/a.txt')
  await m.send(id, 'continuous every 2')
  await until('revised card', () => get().proposal && !get().replying)
  await m.confirm(id, { runNow: false })
  await until('wake', () => get().wakes[0]?.outcome === 'ok')
  assert.equal(get().wakes[0].reason, 'files changed: added inbox/a.txt')
})

test('handled files moved away by a shell command do not wake it again', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'continuous every 1: ARCHIVE whatever lands in the inbox', { runNow: false })
  const get = () => s.current(m, id)
  s.file('inbox/a.txt')
  await until('wake', () => get().wakes[0]?.outcome === 'ok')
  assert.ok(existsSync(join(s.ws, 'done', 'a.txt')))
  await sleep(2500)
  assert.equal(get().wakes.length, 1)
  s.file('inbox/b.txt')
  await until('next wake', () => get().wakes[1]?.outcome === 'ok')
  assert.equal(get().wakes[1].reason, 'files changed: added inbox/b.txt')
})

test('a check script wakes the worker with its output', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'continuous every 1 with a script', { runNow: false })
  const get = () => s.current(m, id)
  assert.equal(get().card!.trigger!.type, 'script')
  await sleep(1500)
  assert.equal(get().wakes.length, 0)
  s.file('flag.txt', 'deploy finished')
  await until('wake', () => get().wakes[0]?.outcome === 'ok')
  assert.equal(get().wakes[0].reason, 'deploy finished')
  await sleep(1500)
  assert.equal(get().wakes.length, 1)
})

test('a relaunch restores employees, resumes interrupted runs and keeps watching', LONG, async (t) => {
  const s = setup(t)
  const m1 = s.manager()
  const id = await s.start(m1, 'continuous every 1: SLOW watch of the inbox', { runNow: false })
  s.file('inbox/a.txt')
  await until('a step in flight', () => s.current(m1, id).run?.step === 'Slow step 1')
  await m1.shutdown()
  assert.equal(JSON.parse(readFileSync(join(s.dir, id, 'employee.json'), 'utf8')).employee.run.state, 'working')
  // A broken record is skipped and left alone.
  const broken = join(s.dir, randomUUID())
  mkdirSync(broken)
  writeFileSync(join(broken, 'employee.json'), '{ not json')

  const m2 = s.manager()
  const get = () => s.current(m2, id)
  assert.equal(m2.list().length, 1)
  assert.ok(existsSync(join(broken, 'employee.json')))
  assert.equal(get().wakes[0].outcome, 'paused')
  await until('resumed round', () => get().wakes[1]?.outcome === 'ok')
  assert.equal(get().wakes[1].reason, 'files changed: added inbox/a.txt')
  assert.match(s.workerPrompts(get()).at(-1)!, /^You were paused while working/)
  await m2.shutdown()

  const m3 = s.manager()
  assert.match(workerText(await m3.transcript(id)), /Woken: files changed: added inbox\/a\.txt/)
  s.file('inbox/c.txt')
  await until('still watching', () => s.current(m3, id).wakes[2]?.outcome === 'ok')
})

test('failed runs are retried and then pause; stop ends scheduling; remove deletes the record', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'continuous every 1: SLOW watch of the inbox', { runNow: false })
  const get = () => s.current(m, id)
  s.broken.spawn = true
  s.file('inbox/a.txt')
  await until('paused after errors', () => get().pauseReason === 'errors')
  assert.equal(get().wakes.length, 3)
  assert.ok(get().wakes.every((w) => w.outcome === 'error'))
  assert.equal(get().error, 'kiro-cli was not found')
  assert.ok(s.notices.some((n) => n.kind === 'error'))

  s.broken.spawn = false
  await m.resume(id)
  await until('a step in flight', () => get().run?.step === 'Slow step 1')
  await m.stop(id)
  assert.equal(displayStatus(get()), 'stopped')
  await until('cancelled', () => !get().run)
  assert.equal(get().wakes.at(-1)!.outcome, 'stopped')
  assert.ok(get().workerSessionId && get().frontSessionId, 'sessions are kept')
  s.file('inbox/b.txt')
  await sleep(1500)
  assert.equal(get().wakes.length, 4)

  await m.remove(id)
  assert.equal(m.list().length, 0)
  assert.ok(!existsSync(join(s.dir, id)))
  assert.ok(s.events.some((e) => e.type === 'removed' && e.id === id))
})

test('a run paused while starting never prompts, and bad requests are refused', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'one-time: tidy the notes')
  const get = () => s.current(m, id)
  assert.equal(get().run!.state, 'starting')
  await m.pause(id)
  assert.equal(get().run, undefined)
  assert.equal(get().wakes[0].outcome, 'paused')
  await sleep(500)
  assert.equal(s.workerPrompts(get()).length, 0)
  await m.resume(id)
  await until('done', () => get().phase === 'done')

  await assert.rejects(m.confirm(id), /no task card/)
  await assert.rejects(m.pause('../../etc'), /Unknown digital employee/)
  await assert.rejects(m.create({ cwd: s.ws, task: '  ' }), /Describe the task/)
  await assert.rejects(m.create({ cwd: 'relative', task: 'x' }), /workspace folder/)
  s.prefs.workspaces[0].trust = 'untrusted'
  await assert.rejects(m.create({ cwd: s.ws, task: 'one-time: x' }), /untrusted/)
})

test('a revision while changed files are being handled does not hand them over again', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'continuous every 1: SLOW watch of the inbox', { runNow: false })
  const get = () => s.current(m, id)
  const revise = async (every: number) => {
    await m.send(id, `continuous every ${every}`)
    await until('revised card', () => get().proposal && !get().replying)
  }
  // Confirmed while the worker is on the files.
  s.file('inbox/a.txt')
  await until('a step in flight', () => get().run?.step === 'Slow step 1')
  await revise(2)
  await m.confirm(id, { runNow: false })
  await until('round done', () => get().wakes[0]?.outcome === 'ok')
  await sleep(3000)
  assert.equal(get().wakes.length, 1)

  // Confirmed before the run for them has prompted: it starts over.
  await revise(1)
  s.file('inbox/b.txt')
  await until('a run starting', () => get().run?.state === 'starting', 15_000, 5)
  await m.confirm(id, { runNow: false })
  await until('second round', () => get().wakes[1]?.outcome === 'ok')
  await sleep(2500)
  assert.deepEqual(get().wakes.map((w) => w.reason), ['files changed: added inbox/a.txt', 'files changed: added inbox/b.txt'])
  assert.equal(get().today.wakes, 2)
  assert.equal(s.workerPrompts(get()).length, 2)
})

test('finish_task from a run under the old card does not end the revised one', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'one-time: SLOW tidy of the notes')
  const get = () => s.current(m, id)
  await until('a step in flight', () => get().run?.step === 'Slow step 1')
  await m.send(id, 'continuous every 60')
  await until('revised card', () => get().proposal && !get().replying)
  await m.confirm(id, { runNow: false })
  await until('the old round to end', () => !get().run)
  // The worker heard about the change, then called finish_task for the old card.
  assert.match(workerText(await m.transcript(id)), /Instructions: The task card was updated/)
  assert.equal(get().phase, 'active')
  assert.equal(get().result, undefined)
  assert.equal(get().card!.mode, 'continuous')
  assert.ok(get().nextCheckAt! > Date.now(), 'the new watch is scheduled')
  assert.equal(get().wakes[0].outcome, 'ok')
})

test('a check script no longer runs once its workspace is untrusted', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'continuous every 1 with a script', { runNow: false })
  const get = () => s.current(m, id)
  s.prefs.workspaces[0].trust = 'untrusted'
  await until('paused', () => get().phase === 'paused')
  assert.equal(get().pauseReason, 'errors')
  assert.equal(get().error, 'untrusted')
  assert.ok(s.notices.some((n) => n.kind === 'error' && n.text === 'untrusted'))
  // The mock's script removes flag.txt whenever it runs; empty, it wakes nothing.
  s.file('flag.txt', '')
  await m.resume(id)
  await until('paused again', () => get().phase === 'paused')
  await sleep(1500)
  assert.ok(existsSync(join(s.ws, 'flag.txt')), 'the script did not run')
  assert.equal(get().wakes.length, 0)
})

test('taking computer control away restarts the running round without it', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'continuous every 60: SLOW check of the inbox', { computerUse: true })
  const get = () => s.current(m, id)
  await until('a step in flight', () => get().run?.step === 'Slow step 1')
  await m.send(id, 'continuous every 30')
  await until('revised card', () => get().proposal && !get().replying)
  await m.confirm(id, { computerUse: false })
  assert.ok(s.sent.some((x) => x.method === 'session/cancel'), 'cancelled without waiting for the step')
  await until('the restarted round', () => get().wakes[1]?.outcome === 'ok')
  assert.equal(get().wakes[0].outcome, 'restarted')
  assert.deepEqual(s.workerServers(), [['digital-employee', 'computer'], ['digital-employee']])
  assert.match(s.workerPrompts(get()).at(-1)!, /Computer control is no longer allowed\./)
})

test('new work after a finished task starts without computer control', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'one-time: tidy the notes', { computerUse: true, maxWakesPerDay: 200 })
  const get = () => s.current(m, id)
  await until('done', () => get().phase === 'done')
  await m.send(id, 'continuous every 60')
  await until('new card', () => get().proposal && !get().replying)
  assert.equal(get().proposal!.computerUse, false)
  assert.equal(get().proposal!.maxWakesPerDay, 50)
})

test('only one employee at a time drives the computer', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const a = await s.start(m, 'continuous every 1: SLOW watch of the inbox', { runNow: false, computerUse: true })
  const b = await s.start(m, 'continuous every 1: SLOW watch of the inbox too', { runNow: false, computerUse: true })
  const first = () => s.current(m, a)
  const second = () => s.current(m, b)
  s.file('inbox/x.txt')
  await until('one running and one waiting', () => !!first().run !== !!second().run && (first().waitingForComputer || second().waitingForComputer))
  assert.equal(displayStatus(first().waitingForComputer ? first() : second()), 'queued')
  await until('both done', () => first().wakes[0]?.outcome === 'ok' && second().wakes[0]?.outcome === 'ok', 30_000)
  const [x, y] = [first().wakes[0], second().wakes[0]].sort((p, q) => p.at - q.at)
  assert.ok(y.at >= x.at + x.ms!, 'the runs did not overlap')
  assert.ok(!first().waitingForComputer && !second().waitingForComputer)
})

test('confirm starts only the card the user saw', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const { id } = await m.create({ cwd: s.ws, task: 'continuous every 60: watch the inbox' })
  const get = () => s.current(m, id)
  await until('task card', () => get().proposal && !get().replying)
  const seen = get().proposalRev
  await m.send(id, 'continuous every 90')
  await until('revised card', () => get().proposalRev !== seen && !get().replying)
  await assert.rejects(m.confirm(id, { proposalRev: seen }), /task card changed/)
  assert.equal(get().phase, 'intake')
  await m.confirm(id, { proposalRev: get().proposalRev, runNow: false })
  assert.equal(get().card!.trigger!.everySeconds, 90)
})

test('the side chat can resume a pause but not lift a daily limit', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'continuous every 1: watch the inbox', { runNow: false, maxWakesPerDay: 1 })
  const get = () => s.current(m, id)
  await m.send(id, 'please pause')
  await until('paused', () => get().phase === 'paused' && !get().replying)
  await m.send(id, 'please resume')
  await until('resumed', () => get().phase === 'active' && !get().replying)

  s.file('inbox/a.txt')
  await until('first wake', () => get().wakes[0]?.outcome === 'ok')
  s.file('inbox/b.txt')
  await until('limit', () => get().pauseReason === 'daily-wake-limit')
  await m.send(id, 'please resume now')
  await until('refused', () => m.chat(id).some((c) => c.role === 'system' && c.code === 'limit' && c.text === 'resume-needs-button') && !get().replying)
  assert.equal(get().phase, 'paused')
  assert.equal(get().today.wakes, 1)
  await m.resume(id)
  await until('second wake', () => get().wakes[1]?.outcome === 'ok')
})

test('the user hears once about each server that needs a sign-in', LONG, async (t) => {
  const s = setup(t)
  s.mockEnv.MOCK_MCP_SIGNIN = '1'
  const m = s.manager()
  const id = await s.start(m, 'continuous every 1: SIGNIN watch of the inbox', { runNow: false })
  const get = () => s.current(m, id)
  s.file('inbox/a.txt')
  await until('first wake', () => get().wakes[0]?.outcome === 'ok')
  s.file('inbox/b.txt')
  await until('second wake', () => get().wakes[1]?.outcome === 'ok')
  assert.ok(s.sent.filter((x) => x.method === 'initialize').every((x) => x.params.clientCapabilities._meta.kiro.openExternalUrl === true))
  // linear: reported in the MCP status. notion: a sign-in page asked for mid-session.
  const lines = m.chat(id).flatMap((c) => (c.role === 'system' && c.code === 'signin' ? [c.text] : []))
  assert.deepEqual(lines.sort(), ['linear', 'notion'])
  assert.deepEqual(s.notices.filter((n) => n.kind === 'signin').map((n) => n.text).sort(), ['linear', 'notion'])
})

test('watched paths that cannot be seen are reported once', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const { id } = await m.create({ cwd: s.ws, task: 'continuous every 1: watch the inbox' })
  const get = () => s.current(m, id)
  await until('task card', () => get().proposal && !get().replying)
  rmSync(join(s.ws, 'inbox'), { recursive: true })
  await m.confirm(id, { runNow: false })
  assert.deepEqual(get().watchProblems, [{ path: 'inbox', problem: 'missing' }])
  await sleep(2500)
  const lines = () => m.chat(id).flatMap((c) => (c.role === 'system' && c.code === 'watch' ? [c.text] : []))
  assert.deepEqual(lines(), ['missing:inbox'])
  assert.equal(s.notices.filter((n) => n.kind === 'watch').length, 1)

  mkdirSync(join(s.ws, 'inbox'))
  s.file('inbox/a.txt')
  await until('wake', () => get().wakes[0]?.outcome === 'ok')
  assert.equal(get().watchProblems, undefined)

  // What can no longer be read was not removed. Root can read anything.
  if (process.getuid?.() === 0) return
  chmodSync(join(s.ws, 'inbox'), 0)
  try {
    await until('warning', () => get().watchProblems)
    assert.deepEqual(get().watchProblems, [{ path: 'inbox', problem: 'unreadable' }])
    await sleep(2500)
    assert.equal(get().wakes.length, 1)
  } finally {
    chmodSync(join(s.ws, 'inbox'), 0o755)
  }
  await until('readable again', () => !get().watchProblems)
  await sleep(1500)
  assert.equal(get().wakes.length, 1)

  // A problem that comes back is shown, without another chat line.
  chmodSync(join(s.ws, 'inbox'), 0)
  try {
    await until('warning again', () => get().watchProblems)
  } finally {
    chmodSync(join(s.ws, 'inbox'), 0o755)
  }
  assert.deepEqual(lines(), ['missing:inbox', 'unreadable:inbox'])
})

test('the replayed work session is capped', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager({}, { logCap: 1 })
  const id = await s.start(m, 'continuous every 1: watch the inbox', { runNow: false })
  const get = () => s.current(m, id)
  for (const [i, name] of ['a', 'b', 'c'].entries()) {
    s.file(`inbox/${name}.txt`)
    await until(`wake ${i + 1}`, () => get().wakes[i]?.outcome === 'ok')
  }
  const resets = s.events.flatMap((e) => (e.type === 'worker' && e.reset ? [e.updates.length] : []))
  assert.equal(resets.length, 2, 'each later wake loads the session again')
  assert.ok(resets.every((n) => n <= 1), `replayed ${resets}`)
  assert.equal((await m.transcript(id)).length, 1)
  // The history is still counted as there, so the rules are not sent again.
  assert.doesNotMatch(s.workerPrompts(get()).at(-1)!, /# Digital employee: worker/)
})

test('changes waiting while paused survive a revision that changes what is watched', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'continuous every 1: watch the inbox', { runNow: false })
  const get = () => s.current(m, id)
  const reasons = () => get().wakes.map((w) => w.reason)
  mkdirSync(join(s.ws, 'requests'))
  s.file('requests/old.txt')

  // Spelled differently, with a folder added: only what was new in the inbox counts.
  await m.pause(id)
  s.file('inbox/a.txt')
  await s.propose(m, id, files(1, './inbox/', 'requests'))
  await m.confirm(id, { runNow: false })
  await until('first wake', () => get().wakes[0]?.outcome === 'ok')
  assert.deepEqual(reasons(), ['files changed: added inbox/a.txt'])

  // The inbox is no longer watched: what arrived there before that is named.
  await m.pause(id)
  s.file('inbox/b.txt')
  rmSync(join(s.ws, 'inbox', 'a.txt'))
  await s.propose(m, id, files(1, 'requests'))
  await m.confirm(id, { runNow: false })
  await until('second wake', () => get().wakes[1]?.outcome === 'ok')
  assert.equal(reasons()[1], 'files changed: added inbox/b.txt, removed inbox/a.txt')

  // Changes under a path that stays watched are found by the next check.
  await m.pause(id)
  s.file('requests/old.txt', 'changed')
  await s.propose(m, id, files(1, 'requests', 'inbox'))
  await m.confirm(id, { runNow: false })
  await until('third wake', () => get().wakes[2]?.outcome === 'ok')
  assert.equal(reasons()[2], 'files changed: modified requests/old.txt')
  await sleep(2500)
  assert.equal(get().wakes.length, 3)
})

test('a revision while idle keeps changes the next check had not seen', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'continuous every 60: watch the inbox', { runNow: false })
  const get = () => s.current(m, id)
  mkdirSync(join(s.ws, 'requests'))
  s.file('requests/old.txt')
  s.file('inbox/a.txt')
  await s.propose(m, id, files(1, 'inbox', 'requests'))
  await m.confirm(id, { runNow: false })
  await until('wake', () => get().wakes[0]?.outcome === 'ok')
  assert.equal(get().wakes[0].reason, 'files changed: added inbox/a.txt')
})

test('changes held back by a limit or a pause are handed over when files are no longer watched', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'continuous every 1: watch the inbox', { runNow: false, maxWakesPerDay: 1 })
  const get = () => s.current(m, id)
  s.file('inbox/a.txt')
  await until('first wake', () => get().wakes[0]?.outcome === 'ok')
  s.file('inbox/b.txt')
  await until('limit', () => get().pauseReason === 'daily-wake-limit')
  // Held by the limit, then by a card that wakes on the clock instead.
  await s.propose(m, id, { trigger: { type: 'interval', everySeconds: 60 } })
  await m.confirm(id, { runNow: false, maxWakesPerDay: 5 })
  await until('second wake', () => get().wakes[1]?.outcome === 'ok')
  assert.equal(get().wakes[1].reason, 'files changed: added inbox/b.txt')

  await s.propose(m, id, files(60, 'inbox'))
  await m.confirm(id, { runNow: false, maxWakesPerDay: 5 })
  await m.pause(id)
  s.file('inbox/c.txt')
  await s.propose(m, id, script('true'))
  await m.confirm(id, { runNow: false, maxWakesPerDay: 5 })
  await until('third wake', () => get().wakes[2]?.outcome === 'ok')
  assert.equal(get().wakes[2].reason, 'files changed: added inbox/c.txt')
})

test('a revision that changes the paths while a run is starting keeps its files', LONG, async (t) => {
  for (const paths of [['inbox', 'requests'], ['requests']]) {
    await t.test(paths.join(), async (t) => {
      const s = setup(t)
      const m = s.manager()
      const id = await s.start(m, 'continuous every 1: watch the inbox', { runNow: false })
      const get = () => s.current(m, id)
      mkdirSync(join(s.ws, 'requests'))
      await s.propose(m, id, files(1, ...paths))
      s.file('inbox/a.txt')
      await until('a run starting', () => get().run?.state === 'starting', 15_000, 5)
      await m.confirm(id, { runNow: false })
      await until('wake', () => get().wakes[0]?.outcome === 'ok')
      assert.equal(get().wakes[0].reason, 'files changed: added inbox/a.txt')
      await sleep(2500)
      assert.equal(get().wakes.length, 1)
    })
  }
})

test('a changed check script keeps what the old one reported', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'continuous every 1 with a script', { runNow: false })
  const get = () => s.current(m, id)

  // Confirmed while the run it woke is starting.
  await s.propose(m, id, script('true'))
  s.file('flag.txt', 'deploy-42 finished')
  await until('a run starting', () => get().run?.state === 'starting', 15_000, 5)
  await m.confirm(id, { runNow: false })
  await until('first wake', () => get().wakes[0]?.outcome === 'ok')
  assert.equal(get().wakes[0].reason, 'deploy-42 finished')

  // Confirmed while the script that consumed the event is still running.
  await s.propose(m, id, script('if [ -f flag.txt ]; then cat flag.txt; rm flag.txt; sleep 1; fi'))
  await m.confirm(id, { runNow: false })
  await s.propose(m, id, script('true'))
  s.file('flag.txt', 'deploy-43 finished')
  await until('the script running', () => !existsSync(join(s.ws, 'flag.txt')), 15_000, 5)
  await m.confirm(id, { runNow: false })
  await until('second wake', () => get().wakes[1]?.outcome === 'ok')
  assert.equal(get().wakes[1].reason, 'deploy-43 finished')

  // Held back by the daily limit while the script is changed.
  await s.propose(m, id, script('cat flag.txt 2>/dev/null; rm -f flag.txt'))
  await m.confirm(id, { runNow: false, maxWakesPerDay: 2 })
  s.file('flag.txt', 'deploy-44 finished')
  await until('limit', () => get().pauseReason === 'daily-wake-limit')
  await s.propose(m, id, script('true'))
  await m.confirm(id, { runNow: false, maxWakesPerDay: 5 })
  await until('third wake', () => get().wakes[2]?.outcome === 'ok')
  assert.equal(get().wakes[2].reason, 'deploy-44 finished')
})

test('a revision mid-run that changes the paths neither repeats nor loses files', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'continuous every 1: SLOW watch of the inbox', { runNow: false, computerUse: true })
  const get = () => s.current(m, id)
  mkdirSync(join(s.ws, 'requests'))
  s.file('requests/old.txt')

  s.file('inbox/a.txt')
  await until('a step in flight', () => get().run?.step === 'Slow step 1')
  // One more arrives while the worker is busy, then the paths change.
  s.file('inbox/late.txt')
  await s.propose(m, id, { goal: 'SLOW watch', ...files(1, 'inbox', 'requests') })
  await m.confirm(id, { runNow: false })
  await until('round for the late one', () => get().wakes[1]?.outcome === 'ok')
  assert.deepEqual(get().wakes.map((w) => w.reason), ['files changed: added inbox/a.txt', 'files changed: added inbox/late.txt'])
  await sleep(2500)
  assert.equal(get().wakes.length, 2)

  // Cut off to take computer control away, and no longer watching the inbox:
  // the restarted round is told about its file.
  s.file('inbox/b.txt')
  await until('a step in flight', () => get().run?.step === 'Slow step 1')
  await s.propose(m, id, { goal: 'SLOW watch', ...files(1, 'requests') })
  await m.confirm(id, { runNow: false, computerUse: false })
  await until('the restarted round', () => get().wakes[3]?.outcome === 'ok')
  assert.equal(get().wakes[2].outcome, 'restarted')
  assert.equal(get().wakes[3].reason, 'files changed: added inbox/b.txt')
  await sleep(2500)
  assert.equal(get().wakes.length, 4)
})

test('a revision mid-run does not report what the worker moved away or wrote itself', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'continuous every 1: SLOW ARCHIVE the inbox', { runNow: false, computerUse: true })
  const get = () => s.current(m, id)
  s.file('inbox/a.txt')
  await until('a step in flight', () => get().run?.step === 'Slow step 1')
  await s.propose(m, id, { goal: 'SLOW ARCHIVE the inbox', ...files(1, 'inbox') })
  await m.confirm(id, { runNow: false, computerUse: false })
  await until('the restarted round', () => get().wakes[1]?.outcome === 'ok')
  // Only the note about the new card: a.txt is in done/.
  assert.equal(get().wakes[1].reason, 'new instructions')

  // The report written into the inbox is not a change to hand over once the inbox is dropped.
  await m.stop(id)
  mkdirSync(join(s.ws, 'requests'))
  const other = await s.start(m, 'continuous every 1: SLOW WRITE_REPORT about the inbox', { runNow: false })
  s.file('inbox/b.txt')
  await until('a step in flight', () => s.current(m, other).run?.step === 'Slow step 1')
  await s.propose(m, other, { goal: 'SLOW WRITE_REPORT', ...files(1, 'requests') })
  await m.confirm(other, { runNow: false })
  await until('round done', () => s.current(m, other).wakes[0]?.outcome === 'ok')
  await sleep(2500)
  assert.equal(s.current(m, other).wakes.length, 1)
})

test('a round cut off at a kiro-cli limit carries on with the same files', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager({ maxContinuations: 1 })
  const id = await s.start(m, 'continuous every 1: CUT_OFF watch of the inbox', { runNow: false })
  const get = () => s.current(m, id)
  const outcomes = () => get().wakes.map((w) => w.outcome)

  // Twice: a finished round starts the count of cut-off ones again.
  for (const [i, name] of ['a', 'b'].entries()) {
    s.file(`inbox/${name}.txt`)
    await until(`round ${name}`, () => get().wakes[2 * i + 1]?.outcome === 'ok')
    assert.equal(get().wakes[2 * i + 1].reason, `files changed: added inbox/${name}.txt`)
    assert.match(s.workerPrompts(get()).at(-1)!, /^Your last turn hit a kiro-cli limit before the work was done\. Continue from where you left off\./)
  }
  assert.deepEqual(outcomes(), ['cut-off', 'ok', 'cut-off', 'ok'])
  assert.equal(get().phase, 'active')
  assert.ok(m.chat(id).some((c) => c.role === 'system' && c.code === 'limit' && c.text === 'cut-off'))
  await sleep(1500)
  assert.equal(get().wakes.length, 4)
})

test('a cut-off round woken by a script keeps what the script reported', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'continuous every 1: CUT_OFF, with a script', { runNow: false })
  const get = () => s.current(m, id)
  // The script removes the file, so it cannot report the event again.
  s.file('flag.txt', 'deploy finished')
  await until('the rest of the round', () => get().wakes[1]?.outcome === 'ok')
  assert.deepEqual(get().wakes.map((w) => [w.reason, w.outcome]), [['deploy finished', 'cut-off'], ['deploy finished', 'ok']])
})

test('a file edited in a cut-off round is still handed to the next one', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'continuous every 1: CUT_OFF ANNOTATE WRITE_REPORT on the inbox', { runNow: false })
  const get = () => s.current(m, id)
  s.file('inbox/a.txt')
  await until('the rest of the round', () => get().wakes[1]?.outcome === 'ok')
  // The file it edited, but not the report it wrote.
  assert.equal(get().wakes[1].reason, 'files changed: added inbox/a.txt')
  await sleep(2500)
  assert.equal(get().wakes.length, 2)
})

test('a task that is cut off every time asks the user, without marking its files handled', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager({ maxContinuations: 2 })
  const id = await s.start(m, 'continuous every 1: ALWAYS_CUT_OFF watch of the inbox', { runNow: false })
  const once = await s.start(m, 'one-time: ALWAYS_CUT_OFF sort the files')
  const get = () => s.current(m, id)
  s.file('inbox/a.txt')
  await until('gives up', () => get().pauseReason === 'needs-user' && s.current(m, once).pauseReason === 'needs-user')
  for (const e of [get(), s.current(m, once)]) {
    assert.deepEqual(e.wakes.map((w) => w.outcome), ['cut-off', 'cut-off', 'cut-off'])
    assert.ok(m.chat(e.id).some((c) => c.role === 'system' && c.code === 'limit' && c.text === 'continuation-limit'))
  }
  await m.resume(id)
  await until('another round', () => get().wakes.length === 4)
  assert.equal(get().wakes[3].reason, 'files changed: added inbox/a.txt')
})

test('an end condition met under the old card is checked again under the new one', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'continuous every 1: watch the inbox', { runNow: false })
  const get = () => s.current(m, id)
  const card = (everySeconds: number) => ({ goal: 'SLOW watch', endsWhen: 'inbox/done.txt exists', ...files(everySeconds, 'inbox') })
  await s.propose(m, id, card(1))
  await m.confirm(id, { runNow: false })
  s.file('inbox/done.txt')
  await until('a step in flight', () => get().run?.step === 'Slow step 1')
  // Only the schedule changes; nothing new will arrive after this round.
  await s.propose(m, id, card(2))
  await m.confirm(id, { runNow: false })
  await until('done', () => get().phase === 'done')
  assert.deepEqual(get().wakes.map((w) => w.outcome), ['ok', 'finished'])
  assert.equal(get().wakes[1].reason, 'the task card changed after finish_task: check its end condition')
  assert.ok(s.notices.some((n) => n.kind === 'finished'))
})

test('withdrawing trust stops what is running at once', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const trust = (value: 'trusted' | 'untrusted') => (s.prefs.workspaces[0].trust = value)
  const id = await s.start(m, 'continuous every 1: SLOW watch of the inbox', { runNow: false })
  const get = () => s.current(m, id)
  s.file('inbox/a.txt')
  await until('a step in flight', () => get().run?.step === 'Slow step 1')
  trust('untrusted')
  await until('paused', () => get().phase === 'paused')
  assert.equal(s.sent.filter((x) => x.method === 'session/cancel').length, 1, 'cancelled without waiting for the step')
  await until('the round to end', () => !get().run)
  assert.equal(get().pauseReason, 'errors')
  assert.equal(get().error, 'untrusted')
  assert.equal(get().wakes[0].outcome, 'paused')
  assert.ok(s.notices.some((n) => n.kind === 'error' && n.text === 'untrusted'))
  // The side chat's process is restarted with the new trust.
  await until('the idle side chat process to close', () => s.processes.size === 0)
  const answer = async (trusted: string) => {
    await m.send(id, 'how is it going?')
    await until('reply', () => !get().replying)
    assert.equal(s.spawned.at(-1)!.trust, trusted)
  }
  await answer('untrusted')

  trust('trusted')
  await answer('trusted')
  await m.resume(id)
  await until('the round again', () => get().wakes[1]?.outcome === 'ok')
  assert.equal(get().wakes[1].reason, 'files changed: added inbox/a.txt')
  assert.match(s.workerPrompts(get()).at(-1)!, /^You were paused while working/)

  // A run that is still starting never prompts.
  const other = await s.start(m, 'one-time: tidy the notes')
  assert.equal(s.current(m, other).run!.state, 'starting')
  trust('untrusted')
  await until('paused', () => s.current(m, other).phase === 'paused')
  await sleep(500)
  assert.ok(!s.sent.some((x) => x.method === 'session/prompt' && x.params.prompt[0].text.includes('Title: one-time: tidy the notes')))

  // A check script that is still running is killed.
  trust('trusted')
  const watcher = await s.start(m, 'continuous every 1 with a script', { runNow: false })
  await s.propose(m, watcher, script('if [ -f flag.txt ]; then rm flag.txt; sleep 2; touch ran.txt; fi'))
  await m.confirm(watcher, { runNow: false })
  s.file('flag.txt')
  await until('the script running', () => !existsSync(join(s.ws, 'flag.txt')), 15_000, 5)
  trust('untrusted')
  await until('paused', () => s.current(m, watcher).phase === 'paused')
  await sleep(2500)
  assert.ok(!existsSync(join(s.ws, 'ran.txt')))
})

test('every file of a large batch is named to the worker, over more rounds when one prompt is full', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager({}, { listCap: 30 })
  const id = await s.start(m, 'continuous every 1: watch the inbox', { runNow: false })
  const get = () => s.current(m, id)
  const round = (n: number) => until(`round ${n}`, () => get().wakes[n - 1]?.outcome === 'ok')

  // More than the wake history shows, within one prompt.
  for (const name of batch(1, 25)) s.file(name)
  await round(1)
  assert.deepEqual(named(s.workerPrompts(get())[0]), batch(1, 25))
  assert.match(get().wakes[0].reason, /^files changed: added inbox\/f001\.txt, .*, added inbox\/f020\.txt, and 5 more$/)

  // More than a prompt takes: the removal and the oldest go first, the rest next round.
  for (const name of batch(26, 70)) s.file(name)
  rmSync(join(s.ws, 'inbox', 'f001.txt'))
  await round(3)
  const [, second, third] = s.workerPrompts(get())
  assert.deepEqual(named(second), [...batch(26, 54), 'inbox/f001.txt'])
  assert.match(woken(second), /, added inbox\/f054\.txt, removed inbox\/f001\.txt, and 16 more that later rounds will list$/)
  assert.deepEqual(named(third), batch(55, 70))
  assert.match(woken(third), /, added inbox\/f070\.txt$/)
  await sleep(2500)
  assert.equal(get().wakes.length, 3)

  // The rest follow right away, not at the next check.
  await m.pause(id)
  for (const name of batch(71, 110)) s.file(name)
  await s.propose(m, id, files(60, 'inbox'))
  await m.confirm(id)
  await round(5)
  assert.deepEqual(s.workerPrompts(get()).slice(3).map(named), [batch(71, 100), batch(101, 110)])
})

test('a large batch under a dropped path is handed over in full, even across a relaunch', LONG, async (t) => {
  const s = setup(t)
  let m = s.manager({}, { listCap: 30 })
  const id = await s.start(m, 'continuous every 1: SLOW watch of the inbox', { runNow: false })
  const get = () => s.current(m, id)
  mkdirSync(join(s.ws, 'requests'))
  await m.pause(id)
  for (const name of batch(1, 45)) s.file(name)
  await s.propose(m, id, { goal: 'SLOW watch', ...files(1, 'requests') })
  await m.confirm(id, { runNow: false })
  // The app quits while the first of the two rounds is working.
  await until('a step in flight', () => get().run?.step === 'Slow step 1')
  await m.shutdown()
  m = s.manager({}, { listCap: 30 })
  await until('both rounds', () => get().wakes[2]?.outcome === 'ok')
  assert.deepEqual(s.workerPrompts(get()).map(named), [batch(1, 30), batch(1, 30), batch(31, 45)])
  await sleep(2500)
  assert.equal(get().wakes.length, 3)
})

test('a large batch cut off by a card change that drops its path is handed over in full', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'continuous every 1: SLOW watch of the inbox', { runNow: false, computerUse: true })
  const get = () => s.current(m, id)
  mkdirSync(join(s.ws, 'requests'))
  for (const name of batch(1, 25)) s.file(name)
  await until('a step in flight', () => get().run?.step === 'Slow step 1')
  // Taking computer control away restarts the round under the new card.
  await s.propose(m, id, { goal: 'SLOW watch', ...files(1, 'requests') })
  await m.confirm(id, { runNow: false, computerUse: false })
  await until('the restarted round', () => get().wakes[1]?.outcome === 'ok')
  assert.deepEqual(s.workerPrompts(get()).map(named), [batch(1, 25), batch(1, 25)])
})

test('a task is not finished while changed files are still to be handed over', LONG, async (t) => {
  const s = setup(t)
  // Rounds that hand files over do not count towards the continuation limit.
  const m = s.manager({ maxContinuations: 0 }, { listCap: 2 })
  // The end condition is met in the first round, with a file still to come.
  const id = await s.start(m, 'continuous every 1: watch the inbox', { runNow: false })
  const get = () => s.current(m, id)
  await s.propose(m, id, { endsWhen: 'inbox/done.txt exists', ...files(1, 'inbox') })
  await m.confirm(id, { runNow: false })
  for (const name of ['a', 'b', 'done']) s.file(`inbox/${name}.txt`)
  await until('done', () => get().phase === 'done')
  assert.deepEqual(get().wakes.map((w) => [w.reason, w.outcome]), [
    ['files changed: added inbox/a.txt, added inbox/b.txt', 'ok'],
    ['files changed: added inbox/done.txt', 'finished']
  ])

  // The same for a one-time card that replaces a watch with files waiting.
  const once = await s.start(m, 'continuous every 1: watch the inbox', { runNow: false })
  const other = () => s.current(m, once)
  await m.pause(once)
  for (const name of ['c', 'd', 'e']) s.file(`inbox/${name}.txt`)
  await s.propose(m, once, { mode: 'once', goal: 'sort the files' })
  await m.confirm(once)
  await until('done', () => other().phase === 'done')
  assert.deepEqual(other().wakes.map((w) => [w.reason, w.outcome]), [
    ['task started; files changed: added inbox/c.txt, added inbox/d.txt', 'ok'],
    ['files changed: added inbox/e.txt', 'finished']
  ])
})

test('a held file the worker edits in a cut-off round is still held', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager({}, { listCap: 2 })
  const id = await s.start(m, 'continuous every 1: CUT_OFF WRITE_REPORT on the inbox', { runNow: false })
  const get = () => s.current(m, id)
  // The worker rewrites report.md, which this round was not given.
  for (const name of ['a.txt', 'b.txt', 'report.md']) s.file(`inbox/${name}`)
  await until('the rest of the round', () => get().wakes[1]?.outcome === 'ok')
  assert.match(woken(s.workerPrompts(get())[1]), /added inbox\/b\.txt, and 1 more that later rounds will list$/)
})

test('applying a card at a daily limit lifts it, as Resume does', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'continuous every 1: watch the inbox', { maxWakesPerDay: 1 })
  const get = () => s.current(m, id)
  await until('first round', () => get().wakes[0]?.outcome === 'ok')
  s.file('inbox/a.txt')
  await until('limit', () => get().pauseReason === 'daily-wake-limit')
  // The new card keeps the limit of one wake a day: today's count starts over.
  await s.propose(m, id, files(2, 'inbox'))
  await m.confirm(id)
  await until('the round after Apply', () => get().wakes[1]?.outcome === 'ok')
  assert.equal(get().phase, 'active')
  assert.equal(m.chat(id).filter((c) => c.role === 'system' && c.code === 'limit').length, 1)
})

test('files waiting when a card is applied are handled in its first round', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'continuous every 1: watch the inbox', { runNow: false })
  const get = () => s.current(m, id)
  await m.pause(id)
  s.file('inbox/a.txt')
  await s.propose(m, id, files(2, 'inbox'))
  await m.confirm(id)
  await until('round', () => get().wakes[0]?.outcome === 'ok')
  // Past the next check: no second round for the same file.
  await sleep(3000)
  assert.deepEqual(get().wakes.map((w) => w.reason), ['task started; files changed: added inbox/a.txt'])
})

test('the project’s extra folders reach every employee session, and a change restarts the side chat', LONG, async (t) => {
  const s = setup(t)
  const lib = join(dirname(s.ws), 'lib')
  const docs = join(dirname(s.ws), 'docs')
  for (const d of [lib, docs]) mkdirSync(d)
  const folders = (extra?: string[]) => (s.prefs.workspaces[0].extraFolders = extra)
  const opened = (method: string) => s.sent.filter((x) => x.method === method).map((x) => x.params.additionalDirectories)
  // One that is missing is left out.
  folders([lib, join(dirname(s.ws), 'gone')])
  let m = s.manager()
  const id = await s.start(m, 'continuous every 1: watch the inbox', { runNow: false })
  const get = () => s.current(m, id)
  const replies = () => m.chat(id).flatMap((c) => (c.role === 'employee' && !c.streaming ? [c.text] : []))
  const tell = async (text: string) => {
    const before = replies().length
    await m.send(id, text)
    await until(`answer to ${text}`, () => replies().length > before && !get().replying)
    return replies().at(-1)
  }
  for (const [i, name] of ['a', 'b'].entries()) {
    s.file(`inbox/${name}.txt`)
    await until(`wake ${i + 1}`, () => get().wakes[i]?.outcome === 'ok')
  }
  assert.deepEqual(opened('session/new'), [[lib], [lib]], 'side chat and work session')
  assert.deepEqual(opened('session/load'), [[lib]], 'the work session again')
  const leftOut = () => m.chat(id).flatMap((c) => (c.role === 'system' && c.code === 'left-out' ? [c.text] : []))
  assert.deepEqual(leftOut(), [join(dirname(s.ws), 'gone')], 'named once, not by each session')

  // The side chat keeps its process until the folders change.
  const spawned = s.spawned.length
  await tell('how is it going?')
  assert.equal(s.spawned.length, spawned)
  folders([lib, docs])
  await tell('how is it going?')
  assert.equal(s.spawned.length, spawned + 1)
  assert.deepEqual(opened('session/load').at(-1), [lib, docs])
  folders(undefined)
  await tell('how is it going?')
  assert.ok(!('additionalDirectories' in s.sent.filter((x) => x.method === 'session/load').at(-1)!.params))

  // Untrusted, it reads inside any of the folders by absolute path, and nothing else.
  folders([lib])
  s.prefs.workspaces[0].trust = 'untrusted'
  for (const path of [join(lib, 'x.txt'), join(s.ws, 'inbox', 'a.txt')]) assert.equal(await tell(`READ_FILE ${path}`), 'Read: accept.')
  for (const path of ['inbox/a.txt', join(docs, 'x.txt'), join(dirname(s.ws), 'x.txt')]) assert.equal(await tell(`READ_FILE ${path}`), 'Read: reject.')
  s.prefs.workspaces[0].trust = 'trusted'

  // The copies of an inherited session, and opening them.
  s.chatSession('sess-chat', 'hi', 'hello')
  const hired = (await m.create({ cwd: s.ws, task: 'one-time: tidy', source: { sessionId: 'sess-chat' } })).id
  await until('task card', () => s.current(m, hired).proposal && !s.current(m, hired).replying)
  assert.deepEqual(opened('session/fork'), [[lib], [lib]])
  assert.deepEqual(opened('session/load').at(-1), [lib])

  // The work session replayed after a relaunch.
  await m.shutdown()
  m = s.manager()
  await m.transcript(id)
  const load = s.sent.filter((x) => x.method === 'session/load').at(-1)!.params
  assert.deepEqual([load.sessionId, load.additionalDirectories], [get().workerSessionId, [lib]])
})

test('an employee moves with its project folder; a renamed folder alone is no change', LONG, async (t) => {
  const s = setup(t)
  let m = s.manager()
  const id = await s.start(m, 'continuous every 1: watch the inbox', { runNow: false })
  const get = () => s.current(m, id)
  const round = (n: number) => until(`wake ${n}`, () => get().wakes[n - 1]?.outcome === 'ok')
  const moves = () => m.chat(id).flatMap((c) => (c.role === 'system' && c.code === 'moved' ? [c.text] : []))
  s.file('inbox/a.txt')
  await round(1)

  // What had not been handled when the folder moved still is, also after a relaunch.
  await m.pause(id)
  s.file('inbox/b.txt')
  const first = `${s.ws}-moved`
  moveProject(s, m, first)
  assert.equal(get().cwd, first)
  assert.deepEqual(moves(), [first])
  await m.shutdown()
  m = s.manager()
  await m.resume(id)
  await round(2)
  assert.equal(get().wakes[1].reason, 'files changed: added inbox/b.txt')

  const second = `${s.ws}-again`
  moveProject(s, m, second)
  await sleep(2500)
  assert.equal(get().wakes.length, 2, 'nothing new in the renamed folder')
  assert.equal(get().watchProblems, undefined)
  writeFileSync(join(second, 'inbox', 'c.txt'), 'data')
  await round(3)
  assert.equal(get().wakes[2].reason, 'files changed: added inbox/c.txt')
  writeFileSync(join(second, 'inbox', 'd.txt'), 'data')
  await round(4)

  // Each move is told once, and the sessions open in the new folder.
  const prompts = s.workerPrompts(get())
  assert.ok(!prompts[0].includes('[Project folder changed]'))
  assert.ok(prompts[1].includes(movedNote(s.ws, first)))
  assert.ok(prompts[2].includes(movedNote(first, second)))
  assert.ok(!prompts[3].includes('[Project folder changed]'))
  const load = s.sent.filter((x) => x.method === 'session/load' && x.params.sessionId === get().workerSessionId).at(-1)!
  assert.equal(load.params.cwd, second)
  assert.equal(s.spawned.at(-1)!.cwd, second)
  const tell = async () => {
    const before = s.prompts(get().frontSessionId).length
    await m.send(id, 'how is it going?')
    await until('answer', () => s.prompts(get().frontSessionId).length > before && !get().replying)
    return s.prompts(get().frontSessionId).at(-1)!
  }
  // The side chat was last prompted before either move.
  assert.ok((await tell()).includes(movedNote(s.ws, second)))
  assert.ok(!(await tell()).includes('[Project folder changed]'))

  // The project's trust holds in the new folder.
  s.prefs.workspaces[0].trust = 'untrusted'
  writeFileSync(join(second, 'inbox', 'e.txt'), 'data')
  await until('paused', () => get().phase === 'paused')
  assert.equal(get().error, 'untrusted')
  assert.equal(get().wakes.length, 4)
})

test('an absolute watched path into a renamed folder is reported missing, without a wake', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'continuous every 1: watch the inbox', { runNow: false })
  const get = () => s.current(m, id)
  const inbox = join(s.ws, 'inbox')
  await s.propose(m, id, files(1, inbox))
  await m.confirm(id, { runNow: false })
  s.file('inbox/a.txt')
  await until('wake', () => get().wakes[0]?.outcome === 'ok')
  moveProject(s, m, `${s.ws}-moved`)
  await until('warning', () => get().watchProblems)
  assert.deepEqual(get().watchProblems, [{ path: inbox, problem: 'missing' }])
  await sleep(2500)
  assert.equal(get().wakes.length, 1, 'its files are not reported as removed')
})

test('a run working while the project moves restarts in the new folder, with its reason and instructions', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const { id } = await m.create({ cwd: s.ws, task: 'continuous every 1: SLOW watch of the inbox' })
  const get = () => s.current(m, id)
  const step = (wakes: number) => until('a step in flight', () => get().wakes.length === wakes && get().run?.step === 'Slow step 1')
  const round = (n: number) => until(`wake ${n}`, () => get().wakes[n - 1]?.outcome === 'ok')
  const cancels = () => s.sent.filter((x) => x.method === 'session/cancel').length
  await until('task card', () => get().proposal && !get().replying)
  await m.send(id, 'also count the lines')
  await until('relayed', () => get().inbox.length === 1 && !get().replying)
  await m.confirm(id)
  await step(1)

  const first = `${s.ws}-moved`
  moveProject(s, m, first)
  assert.equal(cancels(), 1, 'cancelled without waiting for the step')
  await round(2)
  assert.equal(get().wakes[0].outcome, 'restarted')
  assert.equal(get().wakes[1].reason, 'task started')
  const prompt = s.workerPrompts(get()).at(-1)!
  assert.match(prompt, /^You were paused while working\. Continue from where you left off\.\nYou were woken because: task started$/m)
  assert.ok(prompt.includes(movedNote(s.ws, first)))
  assert.match(prompt, /- also count the lines/)
  assert.deepEqual(get().inbox, [])
  assert.equal(s.spawned.at(-1)!.cwd, first)

  // The same for changed files.
  writeFileSync(join(first, 'inbox', 'a.txt'), 'data')
  await step(3)
  const second = `${s.ws}-again`
  moveProject(s, m, second)
  await round(4)
  assert.equal(get().wakes[3].reason, 'files changed: added inbox/a.txt')

  // A run still starting is taken back and started over.
  writeFileSync(join(second, 'inbox', 'b.txt'), 'data')
  await until('a run starting', () => get().run?.state === 'starting', 15_000, 5)
  const third = `${s.ws}-third`
  moveProject(s, m, third)
  await round(5)
  assert.equal(get().wakes[4].reason, 'files changed: added inbox/b.txt')
  assert.equal(get().today.wakes, 5, 'counted once')
  assert.ok(s.workerPrompts(get()).at(-1)!.includes(movedNote(second, third)))

  // A pause under way stays a pause.
  writeFileSync(join(third, 'inbox', 'c.txt'), 'data')
  await step(6)
  await m.pause(id)
  const fourth = `${s.ws}-fourth`
  moveProject(s, m, fourth)
  await until('paused', () => !get().run)
  assert.equal(get().wakes[5].outcome, 'paused')
  assert.equal(get().phase, 'paused')
  await m.resume(id)
  // Moved back while the round that was told of the move works: the next says so.
  await step(7)
  moveProject(s, m, third)
  await round(8)
  assert.equal(get().wakes[7].reason, 'files changed: added inbox/c.txt')
  assert.ok(s.workerPrompts(get()).at(-1)!.includes(movedNote(fourth, third)))
  await sleep(2500)
  assert.equal(get().wakes.length, 8)
})

test('a turn that ends before the move cancels it leaves its files handled', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'continuous every 1: SLOW DEAF_WORK WRITE_REPORT on the inbox', { runNow: false })
  const get = () => s.current(m, id)
  s.file('inbox/a.txt')
  await until('a step in flight', () => get().run?.step === 'Slow step 1')
  const to = `${s.ws}-moved`
  moveProject(s, m, to)
  await until('the round to end', () => !get().run)
  assert.equal(get().wakes[0].outcome, 'ok')
  assert.ok(s.sent.some((x) => x.method === 'session/cancel'))
  // The file it was given, and the report it wrote, count under the new folder.
  await sleep(2500)
  assert.equal(get().wakes.length, 1)
  writeFileSync(join(to, 'inbox', 'b.txt'), 'data')
  await until('next wake', () => get().wakes[1]?.outcome === 'ok')
  assert.equal(get().wakes[1].reason, 'files changed: added inbox/b.txt')
  assert.ok(s.workerPrompts(get()).at(-1)!.includes(movedNote(s.ws, to)))
})

test('a side-chat reply under way ends without an error when the project moves', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'continuous every 60: watch the inbox', { runNow: false })
  const get = () => s.current(m, id)
  await m.send(id, 'LONG_REPLY')
  await until('a reply under way', () => m.chat(id).some((c) => c.role === 'employee' && c.streaming))
  const to = `${s.ws}-moved`
  moveProject(s, m, to)
  await until('ended', () => !get().replying)
  const codes = m.chat(id).flatMap((c) => (c.role === 'system' ? [c.code] : []))
  assert.deepEqual(codes.slice(-2), ['interrupted', 'moved'])
  assert.ok(!codes.includes('error'))
  await until('its process to exit', () => s.processes.size === 0)
  await m.send(id, 'how is it going?')
  await s.reply(m, id, /Here is where things stand/)
  assert.equal(s.spawned.at(-1)!.cwd, to)
  assert.ok(s.prompts(get().frontSessionId).at(-1)!.includes(movedNote(s.ws, to)))
})

test('a main folder renamed before the setting changes holds its employees, without failures', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const watcher = await s.start(m, 'continuous every 1: watch the inbox', { runNow: false })
  const scripted = await s.start(m, 'continuous every 1: script watch', { runNow: false })
  const both = [watcher, scripted]
  const get = (id: string) => s.current(m, id)
  const lines = (id: string) => m.chat(id).flatMap((c) => (c.role === 'system' && c.code === 'watch' ? [c.text] : []))
  s.file('inbox/a.txt')
  await until('first wake', () => get(watcher).wakes[0]?.outcome === 'ok')

  // Renamed on disk, as the user does before choosing the new location.
  const to = `${s.ws}-moved`
  renameSync(s.ws, to)
  await until('both held', () => both.every((id) => get(id).watchProblems))
  const spawned = s.spawned.length
  await sleep(2500)
  for (const id of both) {
    assert.deepEqual(get(id).watchProblems, [{ path: s.ws, problem: 'no-folder' }])
    assert.deepEqual([get(id).phase, get(id).error, get(id).wakes.length], ['active', undefined, id === watcher ? 1 : 0])
    assert.deepEqual(lines(id), [`no-folder:${s.ws}`])
  }
  assert.equal(s.spawned.length, spawned, 'no run was tried')
  assert.deepEqual(s.notices.map((n) => n.kind), ['folder', 'folder'])

  // Renamed back, they carry on by themselves.
  renameSync(to, s.ws)
  await until('both free', () => both.every((id) => !get(id).watchProblems))
  s.file('flag.txt', 'go')
  await until('a script wake', () => get(scripted).wakes[0]?.outcome === 'ok')
  assert.equal(get(watcher).wakes.length, 1)

  // Paused while held: the note still goes once the folder is back.
  renameSync(s.ws, to)
  await until('held', () => get(watcher).watchProblems)
  await m.pause(watcher)
  renameSync(to, s.ws)
  await until('free', () => !get(watcher).watchProblems)
  assert.equal(get(watcher).phase, 'paused')
  await m.resume(watcher)

  // Renamed again, then chosen in the project settings.
  renameSync(s.ws, to)
  await until('held again', () => both.every((id) => get(id).watchProblems))
  assert.deepEqual(lines(watcher), [`no-folder:${s.ws}`], 'told once')
  s.prefs.workspaces[0].path = to
  m.relocate(s.ws, to)
  assert.ok(both.every((id) => !get(id).watchProblems))
  writeFileSync(join(to, 'inbox', 'b.txt'), 'data')
  writeFileSync(join(to, 'flag.txt'), 'again')
  await until('wakes in the new folder', () => both.every((id) => get(id).wakes[1]?.outcome === 'ok'))
  assert.equal(get(watcher).wakes[1].reason, 'files changed: added inbox/b.txt')
  assert.equal(get(scripted).wakes[1].reason, 'again')
})

test('a round under way when the folder is renamed before the setting changes is not lost or failed', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'continuous every 1: SLOW watch of the inbox', { runNow: false })
  const get = () => s.current(m, id)
  const step = (wakes: number) => until('a step in flight', () => get().wakes.length === wakes && get().run?.step === 'Slow step 1')
  const to = `${s.ws}-moved`

  // One that ends normally: what it was given stays handled.
  s.file('inbox/a.txt')
  await step(1)
  renameSync(s.ws, to)
  await until('held', () => get().watchProblems)
  assert.equal(get().wakes[0].outcome, 'ok')
  renameSync(to, s.ws)
  await until('free', () => !get().watchProblems)
  await sleep(2500)
  assert.equal(get().wakes.length, 1, 'its file is not reported again')

  // One that fails is not counted, and is redone in the new folder.
  s.file('inbox/b.txt')
  await step(2)
  renameSync(s.ws, to)
  for (const p of s.processes) p.kill('SIGKILL')
  await until('the round to end', () => !get().run)
  assert.deepEqual([get().wakes[1].outcome, get().error, get().phase], ['paused', undefined, 'active'])
  await sleep(1500)
  assert.equal(get().wakes.length, 2)
  s.prefs.workspaces[0].path = to
  m.relocate(s.ws, to)
  await until('redone', () => get().wakes[2]?.outcome === 'ok')
  assert.equal(get().wakes[2].reason, 'files changed: added inbox/b.txt')
  assert.match(s.workerPrompts(get()).at(-1)!, /^You were paused while working\./)
})

test('a check script that fails as its folder goes away is not counted', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'continuous every 60: watch the inbox', { runNow: false })
  const get = () => s.current(m, id)
  await s.propose(m, id, script(`mv "${s.ws}" "${s.ws}-moved"; exit 1`))
  await m.confirm(id, { runNow: false })
  await until('held', () => get().watchProblems)
  assert.deepEqual([get().watchProblems?.[0].problem, get().error, get().phase], ['no-folder', undefined, 'active'])
})

test('a run whose folder goes away before it is asked for is taken back, without a failure', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'continuous every 1: watch the inbox', { runNow: false })
  const get = () => s.current(m, id)
  const to = `${s.ws}-moved`
  s.broken.onSpawn = () => {
    s.broken.onSpawn = undefined
    renameSync(s.ws, to)
  }
  s.file('inbox/a.txt')
  await until('held', () => get().watchProblems)
  assert.deepEqual([get().wakes, get().today.wakes, get().error, get().phase], [[], 0, undefined, 'active'])
  s.prefs.workspaces[0].path = to
  m.relocate(s.ws, to)
  await until('wake', () => get().wakes[0]?.outcome === 'ok')
  assert.equal(get().wakes[0].reason, 'files changed: added inbox/a.txt')
  assert.ok(!s.workerPrompts(get()).at(-1)!.startsWith('You were paused'))
})

test('what a round wrote or moved while the folder was missing does not wake it again', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'continuous every 1: SLOW WRITE_REPORT on the inbox', { runNow: false })
  const get = () => s.current(m, id)
  const step = (wakes: number) => until('a step in flight', () => get().wakes.length === wakes && get().run?.step === 'Slow step 1')
  const to = `${s.ws}-moved`

  // The report it wrote, and a file it moved away without a tool saying so.
  s.file('inbox/a.txt')
  await step(1)
  renameSync(s.ws, to)
  rmSync(join(to, 'inbox', 'a.txt'))
  await until('held', () => get().watchProblems)
  renameSync(to, s.ws)
  await until('free', () => !get().watchProblems)
  await sleep(2500)
  assert.equal(get().wakes.length, 1)

  // The same when the new location is chosen.
  s.file('inbox/b.txt')
  await step(2)
  renameSync(s.ws, to)
  rmSync(join(to, 'inbox', 'b.txt'))
  await until('held again', () => get().watchProblems)
  s.prefs.workspaces[0].path = to
  m.relocate(s.ws, to)
  await sleep(2500)
  assert.deepEqual(get().wakes.map((w) => w.reason), ['files changed: added inbox/a.txt', 'files changed: added inbox/b.txt'])
  writeFileSync(join(to, 'inbox', 'c.txt'), 'data')
  await until('next wake', () => get().wakes[2]?.outcome === 'ok')
  assert.equal(get().wakes[2].reason, 'files changed: added inbox/c.txt')
})

test('a switch to another existing folder starts from what it holds, with nothing reported removed', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'continuous every 1: watch the inbox', { runNow: false })
  const get = () => s.current(m, id)
  const round = (n: number) => until(`wake ${n}`, () => get().wakes[n - 1]?.outcome === 'ok')
  const inbox = (folder: string, name: string) => join(folder, 'inbox', name)
  const move = (to: string) => {
    const from = s.prefs.workspaces[0].path
    s.prefs.workspaces[0].path = to
    m.relocate(from, to)
  }
  s.file('inbox/a.txt')
  await round(1)

  // Another checkout, with files of its own, one under the same name.
  const other = join(dirname(s.ws), 'other')
  mkdirSync(join(other, 'inbox'), { recursive: true })
  for (const name of ['a.txt', 'z.txt']) writeFileSync(inbox(other, name), 'theirs')
  move(other)
  await sleep(2500)
  assert.equal(get().wakes.length, 1, 'nothing added, modified or removed')
  writeFileSync(inbox(other, 'b.txt'), 'data')
  await round(2)
  assert.equal(get().wakes[1].reason, 'files changed: added inbox/b.txt')

  // A copy: what was not handled yet still is, and nothing else.
  await m.pause(id)
  writeFileSync(inbox(other, 'c.txt'), 'data')
  writeFileSync(inbox(other, 'a.txt'), 'changed')
  rmSync(inbox(other, 'z.txt'))
  const copy = join(dirname(s.ws), 'copy')
  cpSync(other, copy, { recursive: true })
  move(copy)
  await m.resume(id)
  await round(3)
  assert.equal(get().wakes[2].reason, 'files changed: added inbox/c.txt, modified inbox/a.txt, removed inbox/z.txt')

  // A folder without the inbox. The files are where they were, handled or not.
  await m.pause(id)
  writeFileSync(inbox(copy, 'd.txt'), 'data')
  writeFileSync(inbox(copy, 'a.txt'), 'changed again')
  const bare = join(dirname(s.ws), 'bare')
  mkdirSync(bare)
  move(bare)
  await m.resume(id)
  await until('warning', () => get().watchProblems)
  await sleep(2500)
  assert.deepEqual(get().watchProblems, [{ path: 'inbox', problem: 'missing' }])
  assert.equal(get().wakes.length, 3)
})

test('the move note keeps paths of a folder that stays, and a script naming it is pointed out', LONG, async (t) => {
  const s = setup(t)
  const m = s.manager()
  const id = await s.start(m, 'continuous every 60: watch the inbox', { runNow: false })
  const get = () => s.current(m, id)
  const lines = () => m.chat(id).flatMap((c) => (c.role === 'system' && (c.code === 'moved' || c.code === 'old-path') ? [`${c.code} ${c.text}`] : []))
  const card = async (command: string) => {
    await s.propose(m, id, script(command))
    await m.confirm(id, { runNow: false })
  }
  const move = (from: string, to: string) => {
    s.prefs.workspaces[0].path = to
    m.relocate(from, to)
  }
  const told = async () => {
    const before = s.prompts(get().frontSessionId).length
    await m.send(id, 'how is it going?')
    await until('answer', () => s.prompts(get().frontSessionId).length > before && !get().replying)
    return s.prompts(get().frontSessionId).at(-1)!
  }

  // A folder whose name only starts with the old one is another one.
  await card(`cat "${s.ws}-old/flag.txt" 2>/dev/null; true`)
  const next = join(dirname(s.ws), 'next')
  mkdirSync(next)
  move(s.ws, next)
  assert.deepEqual(lines(), [`moved ${next}`])
  assert.ok((await told()).includes(`${movedNote(s.ws, next)} ${s.ws} still exists, so a path under it still names the file there.`))

  await card(`ls "${next}/inbox" 2>/dev/null; true`)
  const third = join(dirname(s.ws), 'third')
  renameSync(next, third)
  move(next, third)
  assert.deepEqual(lines().slice(1), [`moved ${third}`, `old-path ${next}`])
  assert.ok((await told()).includes(`${movedNote(next, third)} Earlier paths under ${next} are outdated: use ${third} instead.`))
})
