// Types shared by the main process, the preload bridge and the renderer.

export interface RpcError {
  code: number
  message: string
  data?: unknown
}

export type RpcResult<T = unknown> = { ok: true; result: T } | { ok: false; error: RpcError }

export interface ConnectOptions {
  cwd: string
  trust: 'trusted' | 'untrusted'
}

export type AcpEvent =
  | { type: 'notification'; connId: string; method: string; params: any }
  | { type: 'request'; connId: string; id: number | string; method: string; params: any }
  | { type: 'stderr'; connId: string; text: string }
  | { type: 'exit'; connId: string; code: number | null; signal: string | null }
  | ({ type: 'response'; connId: string; token: number } & RpcResult)

export interface CliRunResult {
  code: number | null
  stdout: string
  stderr: string
}

export interface CliInfo {
  path: string | null
  version: string | null
  error?: string
}

export interface WorkspacePref {
  /** The main folder: the agent process starts here, and it is the project's key. */
  path: string
  /** More folders the agent reads and writes in, sent as ACP additionalDirectories. */
  extraFolders?: string[]
  /** Earlier main folders, most recent first, so their sessions stay listed. */
  previousPaths?: string[]
  name: string
  trust: 'trusted' | 'untrusted'
  lastOpened: number
  /** Pinned workspaces sort above the rest. */
  pinned?: boolean
  /** Overrides Prefs.approvalPreset for sessions in this workspace. */
  approvalPreset?: ApprovalPreset
  /** Overrides Prefs.sandbox for sessions in this workspace. */
  sandbox?: 'default' | 'on' | 'off'
}

export type ApprovalPreset = 'ask' | 'read' | 'auto' | 'full'

export type Language = 'system' | 'zh' | 'en'

export interface Prefs {
  cliPath: string | null
  language: Language
  theme: 'system' | 'dark' | 'light'
  workspaces: WorkspacePref[]
  approvalPreset: ApprovalPreset
  sandbox: 'default' | 'on' | 'off'
  showThoughts: boolean
  fontSize: number
  sendWith: 'enter' | 'mod-enter'
  /** Give sessions the built-in computer use MCP server (macOS). */
  computerUse: boolean
}

export interface ComputerStatus {
  supported: boolean
  accessibility: boolean
  screen: 'granted' | 'denied' | 'not-determined' | 'restricted' | 'unknown'
}

/** An ACP stdio MCP server entry, as sent in session/new. */
export interface McpServerSpec {
  name: string
  command: string
  args: string[]
  env: { name: string; value: string }[]
}

export interface KiroFile {
  path: string
  rel: string
  category: string
}

export interface KiroTree {
  root: string
  exists: boolean
  files: KiroFile[]
}

export interface PtySpawnOptions {
  cwd: string
  /** 'kiro' runs kiro-cli with args, 'shell' runs the login shell. */
  kind: 'kiro' | 'shell'
  args?: string[]
  env?: Record<string, string>
  cols: number
  rows: number
}

export type MenuAction = 'new-chat' | 'open-workspace' | 'settings' | 'command-palette' | 'toggle-sidebar'
