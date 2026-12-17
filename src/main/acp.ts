import type { ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { AcpEvent, ConnectOptions, RpcError, RpcResult } from '../shared/ipc'
import { spawnCli } from './cli'

interface Pending {
  resolve: (r: RpcResult) => void
  method: string
}

export interface LogEntry {
  t: number
  dir: 'in' | 'out'
  msg: unknown
}

const LOG_LIMIT = 1000

/**
 * One `kiro-cli acp` child process speaking newline-delimited JSON-RPC 2.0
 * over stdio. Protocol semantics live in the renderer; this class only frames
 * messages, correlates responses and forwards everything else.
 */
export class AcpConnection {
  readonly id = randomUUID()
  private proc: ChildProcess
  private nextId = 1
  private pending = new Map<number, Pending>()
  private buf = ''
  private closed = false
  readonly log: LogEntry[] = []

  constructor(
    readonly opts: ConnectOptions,
    private emit: (e: AcpEvent) => void
  ) {
    const args = ['acp', '--agent-engine=v3']
    if (opts.trust === 'untrusted') args.push('--workspace-trust=untrusted')
    this.proc = spawnCli(args, { cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'] })
    this.proc.stdout!.setEncoding('utf8')
    this.proc.stdout!.on('data', (chunk: string) => this.onData(chunk))
    this.proc.stderr!.setEncoding('utf8')
    this.proc.stderr!.on('data', (text: string) => this.emit({ type: 'stderr', connId: this.id, text }))
    this.proc.on('error', (err) => {
      this.emit({ type: 'stderr', connId: this.id, text: `spawn error: ${err.message}\n` })
      this.finish(null, null)
    })
    this.proc.on('exit', (code, signal) => this.finish(code, signal))
    this.proc.stdin!.on('error', () => {})
  }

  private record(dir: 'in' | 'out', msg: unknown) {
    this.log.push({ t: Date.now(), dir, msg })
    if (this.log.length > LOG_LIMIT) this.log.splice(0, this.log.length - LOG_LIMIT)
  }

  private finish(code: number | null, signal: string | null) {
    if (this.closed) return
    this.closed = true
    for (const p of this.pending.values()) {
      p.resolve({ ok: false, error: { code: -32099, message: 'kiro-cli acp exited' } })
    }
    this.pending.clear()
    this.emit({ type: 'exit', connId: this.id, code, signal })
  }

  private onData(chunk: string) {
    this.buf += chunk
    let nl: number
    while ((nl = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, nl).trim()
      this.buf = this.buf.slice(nl + 1)
      if (!line) continue
      let msg: any
      try {
        msg = JSON.parse(line)
      } catch {
        // Non-JSON output on stdout is a diagnostic, not protocol traffic.
        this.emit({ type: 'stderr', connId: this.id, text: line + '\n' })
        continue
      }
      this.record('in', msg)
      this.dispatch(msg)
    }
  }

  private dispatch(msg: any) {
    const hasId = msg.id !== undefined && msg.id !== null
    if (hasId && (msg.result !== undefined || msg.error !== undefined) && !msg.method) {
      const p = this.pending.get(msg.id)
      if (!p) return
      this.pending.delete(msg.id)
      p.resolve(msg.error ? { ok: false, error: msg.error as RpcError } : { ok: true, result: msg.result })
      return
    }
    if (typeof msg.method !== 'string') return
    if (hasId) this.emit({ type: 'request', connId: this.id, id: msg.id, method: msg.method, params: msg.params })
    else this.emit({ type: 'notification', connId: this.id, method: msg.method, params: msg.params })
  }

  private write(msg: object) {
    if (this.closed) return false
    this.record('out', msg)
    this.proc.stdin!.write(JSON.stringify(msg) + '\n')
    return true
  }

  /**
   * Send a request. `done` runs synchronously when the response line is
   * parsed, so the caller can forward it on the same channel as the
   * notifications around it and keep their order.
   */
  request(method: string, params: unknown, done: (r: RpcResult) => void): void {
    if (this.closed) return done({ ok: false, error: { code: -32099, message: 'Connection closed' } })
    const id = this.nextId++
    this.pending.set(id, { resolve: done, method })
    this.write({ jsonrpc: '2.0', id, method, params })
  }

  notify(method: string, params: unknown) {
    this.write({ jsonrpc: '2.0', method, params })
  }

  respond(id: number | string, result: unknown, error?: RpcError) {
    if (error) this.write({ jsonrpc: '2.0', id, error })
    else this.write({ jsonrpc: '2.0', id, result: result ?? null })
  }

  close() {
    if (this.closed) return
    try {
      this.proc.stdin!.end()
    } catch {}
    const p = this.proc
    setTimeout(() => {
      if (p.exitCode === null && p.signalCode === null) p.kill('SIGTERM')
    }, 1500)
  }
}
