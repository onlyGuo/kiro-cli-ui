import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import type { PtySpawnOptions } from '../shared/ipc'
import { cliCommand } from './cli'

type IPty = import('node-pty').IPty

const requireCjs = createRequire(import.meta.url)
let ptyModule: typeof import('node-pty') | null | undefined

function loadPty(): typeof import('node-pty') {
  if (ptyModule === undefined) {
    try {
      ptyModule = requireCjs('node-pty')
    } catch {
      ptyModule = null
    }
  }
  if (!ptyModule) throw new Error('The terminal module (node-pty) is unavailable in this build.')
  return ptyModule
}

const terms = new Map<string, IPty>()

export function spawnPty(
  opts: PtySpawnOptions,
  onData: (id: string, data: string) => void,
  onExit: (id: string, code: number) => void
): string {
  const pty = loadPty()
  let command: string
  let args: string[]
  let env: NodeJS.ProcessEnv
  if (opts.kind === 'kiro') {
    const c = cliCommand(opts.args || [])
    if (!c) throw new Error('kiro-cli was not found. Set its path in Settings → General.')
    command = c.command
    args = c.args
    env = { ...c.env }
    // Let the TUI use colours inside the terminal panel.
    delete env.NO_COLOR
    delete env.KIRO_LOG_NO_COLOR
  } else {
    command = process.platform === 'win32' ? 'powershell.exe' : process.env.SHELL || '/bin/zsh'
    args = process.platform === 'win32' ? [] : ['-l']
    env = { ...process.env }
  }
  const term = pty.spawn(command, args, {
    name: 'xterm-256color',
    cols: Math.max(20, opts.cols | 0),
    rows: Math.max(5, opts.rows | 0),
    cwd: opts.cwd && existsSync(opts.cwd) ? opts.cwd : homedir(),
    env: { ...env, ...(opts.env || {}), TERM: 'xterm-256color', COLORTERM: 'truecolor' } as Record<string, string>
  })
  const id = randomUUID()
  terms.set(id, term)
  term.onData((d) => onData(id, d))
  term.onExit(({ exitCode }) => {
    terms.delete(id)
    onExit(id, exitCode)
  })
  return id
}

export function writePty(id: string, data: string) {
  terms.get(id)?.write(data)
}

export function resizePty(id: string, cols: number, rows: number) {
  try {
    terms.get(id)?.resize(Math.max(20, cols | 0), Math.max(5, rows | 0))
  } catch {}
}

export function killPty(id: string) {
  const t = terms.get(id)
  if (!t) return
  terms.delete(id)
  try {
    t.kill()
  } catch {}
}

export function killAllPty() {
  for (const id of [...terms.keys()]) killPty(id)
}
