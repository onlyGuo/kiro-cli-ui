// Digital employees in the app: the engine in ./employee, its IPC, the small
// chat windows and system notifications. The engine runs in the main process,
// so employees keep working while no window is open.

import { app, BrowserWindow, ipcMain, Notification, powerSaveBlocker, type IpcMainInvokeEvent } from 'electron'
import { join } from 'node:path'
import { MCP_SERVER_NAME, type ConfirmOptions, type CreateInput, type EmployeeEvent, type WatchProblem } from '../shared/employee'
import type { McpServerSpec, RpcResult } from '../shared/ipc'
import { AcpConnection } from './acp'
import { createEmployeeManager, type EmployeeManager, type EmployeeNotice } from './employee/manager'
import { getPrefs } from './prefs'
import { loadWindow, windowOptions } from './window'

interface AppHooks {
  computerServer(): McpServerSpec | null
  language(): 'zh' | 'en'
  /** Brings up the main window on one employee. */
  showInMain(id: string): void
}

const OTHER_INSTANCE = 'Another Super Claude instance runs digital employees. Use that window instead.'

let manager: EmployeeManager | null = null
const windows = new Map<string, BrowserWindow>()
/** Windows showing a work session (by webContents id) and whose it is. */
const watching = new Map<number, string>()

/** Registers the IPC and, in the primary instance, starts the scheduler. */
export function startEmployees(hooks: AppHooks, primary: boolean) {
  registerIpc(hooks)
  // A reloaded window shows no work session any more.
  app.on('web-contents-created', (_e, contents) => contents.on('did-navigate', () => watching.delete(contents.id)))
  // Only one instance runs them, or each would wake them again.
  if (!primary) return
  // Test hook: allows one-second triggers and shortens the waits.
  const minSeconds = Number(process.env.SUPER_CLAUDE_EMPLOYEE_MIN_SECONDS) || 0
  manager = createEmployeeManager({
    dir: join(app.getPath('userData'), 'employees'),
    spawnAgent: (opts, emit) => new AcpConnection(opts, emit),
    mcpServer: (env) => ({
      name: MCP_SERVER_NAME,
      command: process.execPath,
      args: [join(import.meta.dirname, 'employee-mcp.js')],
      env: [...Object.entries(env).map(([name, value]) => ({ name, value })), { name: 'ELECTRON_RUN_AS_NODE', value: '1' }]
    }),
    computerServer: hooks.computerServer,
    prefs: getPrefs,
    notify: (n) => notify(hooks, n),
    emit: broadcast,
    keepAwake,
    ...(minSeconds > 0 ? { timing: { minSeconds, settleMs: 300, continueDelayMs: 300 } } : {})
  })
  try {
    manager.init()
  } catch (e) {
    console.error('Digital employees could not be loaded:', e)
  }
}

export function stopEmployees() {
  void manager?.shutdown()
}

/** Moves the digital employees of a project whose main folder changed. */
export function relocateEmployees(from: string, to: string) {
  manager?.relocate(from, to)
}

function broadcast(event: EmployeeEvent) {
  for (const w of BrowserWindow.getAllWindows()) {
    if (w.isDestroyed()) continue
    // Work sessions are large: only the windows showing one get its updates.
    if (event.type === 'worker' && watching.get(w.webContents.id) !== event.id) continue
    w.webContents.send('employee:event', event)
  }
}

let blocker: number | null = null

/** Keeps macOS from napping the app while a task runs. */
function keepAwake(on: boolean) {
  if (on && blocker === null) blocker = powerSaveBlocker.start('prevent-app-suspension')
  else if (!on && blocker !== null) {
    powerSaveBlocker.stop(blocker)
    blocker = null
  }
}

// ---------------------------------------------------------------------------
// Small chat windows

export function openEmployeeWindow(id: string) {
  let w = windows.get(id)
  if (w && !w.isDestroyed()) {
    if (w.isMinimized()) w.restore()
    w.show()
    w.focus()
    return
  }
  // Cascade, so two of them do not open exactly on top of each other.
  const last = [...windows.values()].at(-1)
  const [x, y] = last && !last.isDestroyed() ? last.getPosition().map((n) => n + 28) : []
  w = new BrowserWindow({
    ...windowOptions(),
    width: 420,
    height: 640,
    minWidth: 340,
    minHeight: 420,
    ...(x === undefined ? {} : { x, y }),
    alwaysOnTop: true,
    fullscreenable: false,
    autoHideMenuBar: true,
    trafficLightPosition: { x: 12, y: 12 }
  })
  windows.set(id, w)
  w.on('closed', () => windows.delete(id))
  loadWindow(w, `employee=${id}`)
}

// ---------------------------------------------------------------------------
// Notifications

const NOTICE_TITLES: Record<EmployeeNotice['kind'], [string, string]> = {
  finished: ['{name} finished', '「{name}」已完成'],
  question: ['{name} needs you', '「{name}」需要你处理'],
  limit: ['{name} paused at a limit', '「{name}」达到上限，已暂停'],
  error: ['{name} ran into an error', '「{name}」出错了'],
  report: ['Report from {name}', '「{name}」的汇报'],
  signin: ['{name} needs a sign-in', '「{name}」需要登录'],
  watch: ['{name} cannot see a watched path', '「{name}」看不到监听的文件'],
  folder: ['{name} cannot find its project folder', '「{name}」找不到项目文件夹']
}

/** The engine's codes; other notice text comes from the agent. */
const NOTICE_TEXT = new Map<string, [string, string]>([
  ['daily-wake-limit', ['Today’s wake limit is used up. Resume to allow more.', '今天的唤醒次数已用完，点“继续”可放行。']],
  ['daily-credit-limit', ['Today’s credit limit is used up. Resume to allow more.', '今天的积分额度已用完，点“继续”可放行。']],
  ['continuation-limit', ['Still not finished after many rounds. Check on it.', '执行了很多轮仍未完成，需要你看一下。']],
  ['refusal', ['The model declined this request.', '模型拒绝处理这个请求。']],
  ['untrusted', ['The workspace is untrusted.', '工作区不受信任。']]
])

const WATCH_TEXT: Record<WatchProblem['problem'], [string, string]> = {
  missing: ['{path} does not exist.', '{path} 不存在。'],
  unreadable: ['{path} cannot be read.', '无法读取 {path}。'],
  'too-large': ['{path} has too many files: changes past 20000 are not seen.', '{path} 里的文件太多，超过 20000 个以后的改动看不到。'],
  'no-folder': ['{path} does not exist. If it moved, choose its new location in Project settings.', '{path} 不存在。如果换了位置，请在“项目设置”中选择它的新位置。']
}

function noticeBody(n: EmployeeNotice, i: 0 | 1): string {
  if (n.kind === 'signin') {
    return [
      `Sign in to ${n.text} from the MCP servers panel of a chat in its workspace; the next round uses it.`,
      `请在它所在工作区任一对话的“MCP 服务器”面板中登录 ${n.text}，下一轮执行就能用上。`
    ][i]
  }
  if (n.kind === 'watch' || n.kind === 'folder') {
    const colon = n.text.indexOf(':')
    const problem = WATCH_TEXT[n.text.slice(0, colon) as WatchProblem['problem']]
    return problem[i].replace('{path}', () => n.text.slice(colon + 1))
  }
  return NOTICE_TEXT.get(n.text)?.[i] ?? n.text
}

// Kept until dismissed, or the click handler can be garbage collected.
const shown = new Set<Notification>()

function notify(hooks: AppHooks, n: EmployeeNotice) {
  if (!Notification.isSupported()) return
  const i = hooks.language() === 'zh' ? 1 : 0
  const note = new Notification({
    title: NOTICE_TITLES[n.kind][i].replace('{name}', () => n.name),
    body: noticeBody(n, i).slice(0, 300)
  })
  shown.add(note)
  // Not every dismissal fires 'close', so bound it.
  if (shown.size > 50) shown.delete(shown.values().next().value!)
  note.on('click', () => {
    shown.delete(note)
    openEmployeeWindow(n.id)
  })
  note.on('close', () => shown.delete(note))
  note.show()
}

// ---------------------------------------------------------------------------
// IPC

function text(v: unknown, max: number): string {
  if (typeof v !== 'string' || v.length > max) throw new Error('Invalid arguments')
  return v
}

/** A session to continue from. Its title is only shown and quoted, so a long one is cut. */
function sourceSession(v: any): CreateInput['source'] {
  if (v === undefined) return undefined
  return { sessionId: text(v?.sessionId, 200), title: typeof v?.title === 'string' ? v.title.slice(0, 1000) : undefined }
}

function confirmOptions(o: any): ConfirmOptions {
  // Without the revision the user saw, a newer card could be started unread.
  if (!Number.isInteger(o?.proposalRev)) throw new Error('Invalid arguments')
  const out: ConfirmOptions = { proposalRev: o.proposalRev }
  if (typeof o?.runNow === 'boolean') out.runNow = o.runNow
  if (typeof o?.computerUse === 'boolean') out.computerUse = o.computerUse
  for (const [key, max] of [['maxWakesPerDay', 10_000], ['maxCreditsPerDay', 100_000]] as const) {
    const v = o?.[key]
    if (v === undefined) continue
    if (typeof v !== 'number' || !(v > 0) || v > max) throw new Error('Invalid arguments')
    out[key] = v
  }
  return out
}

/** Hires whose session is still being copied, for the window's Cancel. */
const hiring = new Map<string, AbortController>()

function registerIpc(hooks: AppHooks) {
  const handle = (name: string, fn: (e: IpcMainInvokeEvent, ...args: any[]) => unknown) =>
    ipcMain.handle(`employee:${name}`, async (e, ...args): Promise<RpcResult> => {
      try {
        return { ok: true, result: await fn(e, ...args) }
      } catch (err) {
        return { ok: false, error: { code: -32603, message: err instanceof Error ? err.message : String(err) } }
      }
    })
  const engine = () => {
    if (!manager) throw new Error(OTHER_INSTANCE)
    return manager
  }
  const known = (v: unknown) => {
    const id = text(v, 64)
    if (!engine().list().some((e) => e.id === id)) throw new Error('Unknown digital employee')
    return id
  }

  handle('list', () => manager?.list() ?? [])
  // The chat and the work log go out on the event channel, in order with the
  // live updates around them.
  handle('chat', (e, v) => {
    const id = text(v, 64)
    e.sender.send('employee:event', { type: 'chat-reset', id, entries: engine().chat(id) } satisfies EmployeeEvent)
  })
  handle('transcript', async (e, v) => {
    const id = text(v, 64)
    // Live updates of the work session go to this window from now on.
    watching.set(e.sender.id, id)
    const updates = await engine().transcript(id)
    if (!e.sender.isDestroyed()) e.sender.send('employee:event', { type: 'worker', id, updates, reset: true } satisfies EmployeeEvent)
  })
  handle('unwatch', (e, v) => {
    if (watching.get(e.sender.id) === text(v, 64)) watching.delete(e.sender.id)
  })
  // The window names each hire with a token, so cancelCreate can stop it.
  handle('create', async (e, input, token) => {
    const employees = engine()
    const key = `${e.sender.id}:${text(token, 64)}`
    const abort = new AbortController()
    hiring.set(key, abort)
    try {
      return await employees.create({ cwd: text(input?.cwd, 4096), task: text(input?.task, 20_000), source: sourceSession(input?.source) }, abort.signal)
    } finally {
      hiring.delete(key)
    }
  })
  handle('cancelCreate', (e, token) => hiring.get(`${e.sender.id}:${text(token, 64)}`)?.abort())
  handle('send', (_e, v, message) => engine().send(text(v, 64), text(message, 20_000)))
  handle('confirm', (_e, v, options) => engine().confirm(text(v, 64), confirmOptions(options)))
  handle('pause', (_e, v) => engine().pause(text(v, 64)))
  handle('resume', (_e, v) => engine().resume(text(v, 64)))
  handle('stop', (_e, v) => engine().stop(text(v, 64)))
  handle('stopReply', (_e, v) => engine().stopReply(text(v, 64)))
  handle('remove', async (_e, v) => {
    const id = text(v, 64)
    await engine().remove(id)
    windows.get(id)?.close()
  })
  handle('openWindow', (_e, v) => openEmployeeWindow(known(v)))
  handle('showInMain', (_e, v) => hooks.showInMain(known(v)))
  handle('setPinned', (e, on) => {
    const w = BrowserWindow.fromWebContents(e.sender)
    if (w && [...windows.values()].includes(w)) w.setAlwaysOnTop(on === true)
  })
}
