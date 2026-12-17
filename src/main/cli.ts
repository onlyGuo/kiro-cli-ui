import { execFile, spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { accessSync, constants, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import type { CliInfo, CliRunResult } from '../shared/ipc'
import { getPrefs } from './prefs'

const isWin = process.platform === 'win32'
let shellPath: string | null = null

/**
 * Apps launched from Finder/Dock get a minimal PATH. Ask the user's login
 * shell for its PATH once so kiro-cli (and the tools it runs) resolve the
 * same way they do in a terminal.
 */
export async function loadShellPath(): Promise<void> {
  if (isWin || shellPath !== null) return
  const shell = process.env.SHELL || '/bin/zsh'
  shellPath = await new Promise<string>((resolve) => {
    execFile(
      shell,
      ['-ilc', 'printf "__KIRO_PATH__%s__KIRO_PATH__" "$PATH"'],
      { timeout: 5000, env: process.env },
      (_err, stdout) => {
        const m = /__KIRO_PATH__(.*)__KIRO_PATH__/s.exec(stdout || '')
        resolve(m ? m[1] : '')
      }
    )
  })
  if (shellPath) {
    const merged = new Set([...shellPath.split(delimiter), ...(process.env.PATH || '').split(delimiter)])
    process.env.PATH = [...merged].filter(Boolean).join(delimiter)
  }
}

function isExecutable(p: string): boolean {
  try {
    accessSync(p, isWin ? constants.F_OK : constants.X_OK)
    return true
  } catch {
    return false
  }
}

export function findCli(): string | null {
  const configured = process.env.KIRO_CLI_PATH || getPrefs().cliPath
  if (configured) return existsSync(configured) ? configured : null
  const names = isWin ? ['kiro-cli.exe', 'kiro-cli.cmd'] : ['kiro-cli']
  const dirs = [
    ...(process.env.PATH || '').split(delimiter),
    join(homedir(), '.local', 'bin'),
    '/usr/local/bin',
    '/opt/homebrew/bin'
  ]
  for (const d of dirs) {
    for (const n of names) {
      const p = join(d, n)
      if (d && isExecutable(p)) return p
    }
  }
  return null
}

/**
 * Resolve how to launch the CLI. A .js/.mjs path (the bundled mock used for
 * development) runs under Electron's own Node runtime.
 */
export function cliCommand(args: string[]): { command: string; args: string[]; env: NodeJS.ProcessEnv } | null {
  const bin = findCli()
  if (!bin) return null
  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1', KIRO_LOG_NO_COLOR: '1' }
  if (/\.(c|m)?js$/.test(bin)) {
    return { command: process.execPath, args: [bin, ...args], env: { ...env, ELECTRON_RUN_AS_NODE: '1' } }
  }
  return { command: bin, args, env }
}

export function spawnCli(args: string[], opts: SpawnOptions): ChildProcess {
  const c = cliCommand(args)
  if (!c) throw new Error('kiro-cli was not found. Set its path in Settings → General.')
  return spawn(c.command, c.args, { ...opts, env: { ...c.env, ...(opts.env || {}) } })
}

// Subcommands the GUI may run non-interactively. `acp` has its own channel,
// and interactive commands (login, plain chat) run in the terminal panel.
const ALLOWED = new Set([
  '--version',
  'version',
  'whoami',
  'logout',
  'settings',
  'mcp',
  'agent',
  'chat',
  'diagnostic',
  'update',
  'integrations',
  'issue'
])
const CHAT_FLAGS = ['--list-sessions', '--list-models', '--delete-session', '--no-interactive']

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g

export function runCli(args: string[], cwd?: string, timeoutMs = 60_000): Promise<CliRunResult> {
  if (!Array.isArray(args) || args.some((a) => typeof a !== 'string')) {
    return Promise.reject(new Error('Invalid arguments'))
  }
  if (!ALLOWED.has(args[0])) return Promise.reject(new Error(`Subcommand not allowed: ${args[0]}`))
  if (args[0] === 'chat' && !args.some((a) => CHAT_FLAGS.some((f) => a === f || a.startsWith(f + '=')))) {
    return Promise.reject(new Error('Interactive chat runs in the Terminal panel'))
  }
  if (args[0] === 'settings' && args[1] === 'open') {
    return Promise.reject(new Error('Use the settings editor instead of `settings open`'))
  }
  const c = cliCommand(args)
  if (!c) return Promise.reject(new Error('kiro-cli was not found. Set its path in Settings → General.'))
  return new Promise((resolve) => {
    // execFile never goes through a shell, so arguments cannot be reinterpreted.
    const child = execFile(
      c.command,
      c.args,
      { cwd: cwd || homedir(), env: c.env, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const code = err && typeof (err as any).code === 'number' ? (err as any).code : err ? 1 : 0
        resolve({
          code,
          stdout: String(stdout).replace(ANSI, ''),
          stderr: String(stderr).replace(ANSI, '') || (err && !stderr ? err.message : '')
        })
      }
    )
    child.stdin?.end()
  })
}

export async function cliInfo(): Promise<CliInfo> {
  const path = findCli()
  if (!path) return { path: null, version: null, error: 'kiro-cli was not found on PATH' }
  try {
    const r = await runCli(['--version'], undefined, 15_000)
    const version = (r.stdout || r.stderr).trim().split('\n')[0] || null
    return { path, version }
  } catch (e: any) {
    return { path, version: null, error: e.message }
  }
}
