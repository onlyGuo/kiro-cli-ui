// One kiro-cli ACP connection driven from the main process, for digital
// employees (chat tabs are driven by the renderer). AcpConnection satisfies
// AgentPort; tests plug in their own.

import { realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, sep } from 'node:path'
import { MCP_SERVER_NAME } from '../../shared/employee.ts'
import type { AcpEvent, ConnectOptions, RpcError, RpcResult } from '../../shared/ipc.ts'
import { resolvePath } from './triggers.ts'

export interface AgentPort {
  /** `done` runs synchronously, in order with the notifications around the reply. */
  request(method: string, params: unknown, done: (r: RpcResult) => void): void
  notify(method: string, params: unknown): void
  respond(id: number | string, result: unknown, error?: RpcError): void
  close(): void
}

export type SpawnAgent = (opts: ConnectOptions, emit: (e: AcpEvent) => void) => AgentPort

export type Role = 'front' | 'worker'

export type PermissionResult = {
  outcome: { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' }
  /** Sent with a refusal, for the model to read. */
  _meta?: { kiro: { rejectionReason: string } }
}

// kiro-cli shows the model "The user rejected this tool call: <reason>", so each
// reason starts by saying it was not the user.
const AUTOMATIC = 'The user was not asked: the Super Claude app refused this call automatically'
const SAFETY_REFUSAL = `${AUTOMATIC} because a kiro-cli safety check flagged it. Do not retry it. Act only on the specific files or resources the task needs, or tell the user what you wanted to run so they can do it themselves.`
const UNTRUSTED_REFUSAL = `${AUTOMATIC} because the workspace is marked untrusted, which makes this session read-only: it may read files inside the workspace and use the digital-employee tools. Do not retry it. Tell the user if the request needs a trusted workspace.`
const RELATIVE_REFUSAL = `${AUTOMATIC} because the workspace is marked untrusted, which makes this session read-only, and with several project folders a relative path cannot be checked. To read a file in one of them, use its absolute path.`

/**
 * Answers an approval request nobody will see. A digital employee's requests are
 * all approved, except the ones kiro-cli's safety checks flag. `readOnlyIn` is
 * the folder or folders (the main one first) of a session that may only read,
 * because its workspace is untrusted. Only one-off options are ever chosen: an
 * "always" option would write rules into the user's permissions.yaml. kiro-cli
 * also asks questions and confirms safety blocks this way.
 */
export function choosePermission(params: any, readOnlyIn?: string | string[]): PermissionResult {
  const options: any[] = Array.isArray(params?.options) ? params.options : []
  const meta = params?._meta?.kiro ?? {}
  const consent = meta.consent ?? {}
  // A question with choices is for a person: do not pick an answer for them.
  if (meta.askKind === 'question' || meta.askKind === 'requirements_question') return { outcome: { outcome: 'cancelled' } }
  // kiro-cli's safety checks: its infrastructure safety block, and deleting the
  // folder that holds the workspace or home.
  const dangerous =
    meta.askKind === 'safety_override' ||
    String(params?.toolCall?.toolCallId ?? '').startsWith('safety-override-') ||
    (consent.persistableConsent === false && String(consent.persistableConsentReason ?? '').startsWith('This command deletes '))
  // A read-only session keeps this app's tools and reading inside its folders.
  const folders = readOnlyIn === undefined ? undefined : [readOnlyIn].flat()
  const permitted =
    !folders ||
    meta.mcpTool?.identity?.serverName === MCP_SERVER_NAME ||
    (consent.capability === 'fs_read' && insideFolders(folders, consent.resource))
  const relative = !!folders && folders.length > 1 && consent.capability === 'fs_read' && typeof consent.resource === 'string' && !isAbsolute(consent.resource)
  const refusal = dangerous ? SAFETY_REFUSAL : permitted ? undefined : relative ? RELATIVE_REFUSAL : UNTRUSTED_REFUSAL
  const option = options.find((o) => o?.kind === (refusal ? 'reject_once' : 'allow_once'))
  if (typeof option?.optionId !== 'string') return { outcome: { outcome: 'cancelled' } }
  const outcome = { outcome: 'selected' as const, optionId: option.optionId }
  return refusal ? { outcome, _meta: { kiro: { rejectionReason: refusal } } } : { outcome }
}

/** The real path of what exists, with the rest appended. */
export function realPath(p: string): string {
  try {
    return realpathSync.native(p)
  } catch {
    const parent = dirname(p)
    return parent === p ? p : join(realPath(parent), basename(p))
  }
}

/**
 * Whether a read stays inside one of the folders (the first is the session's
 * cwd) once symlinks are followed. With several folders a relative path is
 * refused: kiro-cli reads '<folder name>/x' in the folder of that name, so
 * resolving it against the cwd could judge the wrong file.
 */
function insideFolders(folders: string[], resource: unknown): boolean {
  // ".." is refused: after a symlink the OS takes it further out than it reads.
  if (typeof resource !== 'string' || !resource || resource.split(/[\\/]/).includes('..')) return false
  if (folders.length > 1 && !isAbsolute(resource)) return false
  // A whole folder is asked for as "<folder>/**".
  const target = realPath(resolvePath(folders[0], resource.replace(/\/\*\*$/, '') || '/'))
  return folders.some((folder) => {
    const root = realPath(resolvePath(folder, '.'))
    return target === root || target.startsWith(root.endsWith(sep) ? root : root + sep)
  })
}

export class AgentError extends Error {
  code: number
  data?: unknown

  constructor(error: RpcError) {
    super(error.message)
    this.code = error.code
    this.data = error.data
  }
}

/** True when session/load failed because kiro-cli no longer has the session. */
export function isSessionGone(err: unknown): boolean {
  const e = err as { message?: string; data?: any }
  const details = typeof e?.data === 'string' ? e.data : (e?.data?.details ?? '')
  return /session .*not found|unknown session/i.test(`${e?.message ?? ''} ${details}`)
}

export interface AgentHandlers {
  update(sessionId: string, update: any): void
  permission(params: any): PermissionResult
  /** A URL (usually an MCP sign-in) the agent wanted opened; `what` names it. */
  openUrl(url: string, what?: string): void
  notification?(method: string, params: any): void
}

export class AgentClient {
  /** agentCapabilities from initialize. */
  capabilities: any = {}
  exited = false
  readonly closed: Promise<void>
  private port: AgentPort
  private handlers: AgentHandlers
  private stderr = ''

  constructor(spawnAgent: SpawnAgent, opts: ConnectOptions, handlers: AgentHandlers) {
    this.handlers = handlers
    let exit = () => {}
    this.closed = new Promise<void>((resolve) => (exit = resolve))
    this.port = spawnAgent(opts, (e) => {
      if (e.type === 'exit') {
        this.exited = true
        exit()
      } else this.receive(e)
    })
  }

  async initialize(): Promise<void> {
    const r = await this.request('initialize', {
      protocolVersion: 1,
      // openExternalUrl: kiro-cli only asks a client that declares it to open a
      // sign-in page, and the user has to hear about that.
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, _meta: { kiro: { openExternalUrl: true } } },
      clientInfo: { name: 'super-claude', title: 'Super Claude', version: '0.1.0' }
    })
    this.capabilities = r?.agentCapabilities ?? {}
  }

  /** `onReply` runs synchronously when the reply arrives, before later notifications. */
  request<T = any>(method: string, params: unknown, onReply?: (r: RpcResult) => void): Promise<T> {
    return new Promise((resolve, reject) => {
      this.port.request(method, params, (r) => {
        this.guard(() => onReply?.(r))
        if (r.ok) return resolve(r.result as T)
        // -32099: the process is gone; its last words say why.
        const last = r.error.code === -32099 ? this.stderr.trim().split('\n').pop() : ''
        reject(new AgentError(last ? { ...r.error, message: `${r.error.message}: ${last}` } : r.error))
      })
    })
  }

  notify(method: string, params: unknown) {
    this.port.notify(method, params)
  }

  /** Ends the process; resolves once it exited, or after 3 seconds. */
  async close(): Promise<void> {
    if (this.exited) return
    this.guard(() => this.port.close())
    let timer: NodeJS.Timeout | undefined
    await Promise.race([this.closed, new Promise<void>((resolve) => (timer = setTimeout(resolve, 3000)))])
    clearTimeout(timer)
  }

  private receive(e: AcpEvent) {
    this.guard(() => {
      if (e.type === 'stderr') this.stderr = (this.stderr + e.text).slice(-4000)
      else if (e.type === 'notification') {
        if (e.method === 'session/update') this.handlers.update(e.params?.sessionId, e.params?.update ?? {})
        else this.handlers.notification?.(e.method, e.params)
      } else if (e.type === 'request') this.answer(e.id, e.method, e.params)
    })
  }

  private answer(id: number | string, method: string, params: any) {
    if (method === 'session/request_permission') return this.port.respond(id, this.handlers.permission(params))
    if (method === '_kiro/openExternalUrl') {
      this.port.respond(id, null, { code: -32000, message: 'Nobody is watching this session, so the URL was not opened' })
      return this.handlers.openUrl(String(params?.url ?? ''), params?.serverName ?? params?.reason ?? params?.title)
    }
    this.port.respond(id, null, { code: -32601, message: `Method not supported by Super Claude: ${method}` })
  }

  // A bad message from the agent must not take down the app.
  private guard(fn: () => void) {
    try {
      fn()
    } catch (err) {
      console.warn('digital employee: could not handle an agent message', err)
    }
  }
}
