// Loose ACP shapes. Fields the agent may omit are optional, and unknown
// fields are preserved so nothing the server sends is lost.

export type ContentBlock =
  | { type: 'text'; text: string; [k: string]: any }
  | { type: 'image'; data: string; mimeType: string; uri?: string; [k: string]: any }
  | { type: 'resource_link'; uri: string; name: string; mimeType?: string; [k: string]: any }
  | { type: 'resource'; resource: { uri: string; text?: string; blob?: string; mimeType?: string }; [k: string]: any }
  | { type: string; [k: string]: any }

export interface PermissionOption {
  optionId: string
  name: string
  kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always' | string
}

export interface ConfigSelectOption {
  value: string
  name: string
  description?: string | null
}

export interface ConfigOption {
  id: string
  name: string
  description?: string | null
  category?: string | null
  type: 'select' | 'boolean' | string
  currentValue: any
  options?: ConfigSelectOption[] | { group: string; name: string; options: ConfigSelectOption[] }[]
}

export interface SessionMode {
  id: string
  name: string
  description?: string | null
}

export interface ModeState {
  currentModeId: string
  availableModes: SessionMode[]
}

export interface AvailableCommand {
  name: string
  description: string
  input?: { hint: string } | null
}

export interface PlanEntry {
  content: string
  priority?: string
  status: 'pending' | 'in_progress' | 'completed' | string
}

export interface PendingPermission {
  key: string
  connId: string
  reqId: number | string
  sessionId: string
  toolCall: any
  options: PermissionOption[]
  consent?: any
  mcpTool?: any
  resolved?: string
}

export interface ToolState {
  toolCallId: string
  title: string
  name?: string | null
  kind?: string | null
  status?: string | null
  content: any[]
  locations: { path: string; line?: number | null }[]
  rawInput?: any
  rawOutput?: any
  meta?: any
  permission?: PendingPermission
}

/**
 * A message sent while a turn runs. kiro-cli queues it and hands it to the
 * agent at its next step. `sending` until kiro-cli accepts it, `queued` until
 * it reaches the agent, then `delivered`. `dropped` if the turn was stopped first.
 */
export interface SteerState {
  id?: string
  state: 'sending' | 'queued' | 'delivered' | 'dropped'
}

export type Item =
  | { kind: 'user'; id: string; blocks: ContentBlock[]; messageId?: string; local?: boolean; steer?: SteerState }
  | { kind: 'agent'; id: string; text: string; messageId?: string; extra?: ContentBlock[] }
  | { kind: 'thought'; id: string; text: string; messageId?: string }
  | { kind: 'tool'; id: string; tool: ToolState }
  | { kind: 'permission'; id: string; perm: PendingPermission }
  | { kind: 'notice'; id: string; level: 'info' | 'warning' | 'error'; text: string; detail?: string }
  | { kind: 'turn'; id: string; elapsedMs?: number; stopReason?: string; summary?: any }
  | { kind: 'compaction'; id: string; status: string; summary: string; error?: string | null }
  | { kind: 'subagent'; id: string; sessionId: string; title?: string | null; state?: string }
  | { kind: 'message'; id: string; messageId: string; text: string; from?: string | null; to?: string | null }
  | { kind: 'plan_doc'; id: string; content: string; path?: string | null }

export interface QueuedPrompt {
  id: string
  blocks: ContentBlock[]
}

export interface SessionState {
  id: string
  connId: string
  cwd: string
  title?: string | null
  updatedAt?: string | null
  items: Item[]
  running: boolean
  turnStartedAt?: number
  loading: boolean
  modes?: ModeState | null
  configOptions: ConfigOption[]
  commands: AvailableCommand[]
  plan?: PlanEntry[] | null
  contextPct?: number | null
  usage?: { used: number; size: number; cost?: { amount: number; currency: string } | null } | null
  suggestions: ContentBlock[][]
  queue: QueuedPrompt[]
  /** messageId / toolCallId → cursorId, for fork and rewind. */
  cursors: Record<string, string>
  lastTurn?: any
  seq: number
}
