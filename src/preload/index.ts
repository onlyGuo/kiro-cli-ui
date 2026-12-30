import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { ConfirmOptions, CreateInput, Employee, EmployeeEvent } from '../shared/employee'
import type {
  AcpEvent,
  CliInfo,
  CliRunResult,
  ComputerStatus,
  ConnectOptions,
  KiroTree,
  McpServerSpec,
  MenuAction,
  Prefs,
  PtySpawnOptions,
  RpcError,
  RpcResult
} from '../shared/ipc'
import type { WorkspacePatch } from '../shared/workspace'

function on<T>(channel: string, cb: (payload: T) => void): () => void {
  const fn = (_e: unknown, payload: T) => cb(payload)
  ipcRenderer.on(channel, fn)
  return () => ipcRenderer.removeListener(channel, fn)
}

// Pending ACP requests, settled from the ordered event stream.
let token = 0
const waiting = new Map<number, (r: RpcResult) => void>()
const listeners = new Set<(e: AcpEvent) => void>()
ipcRenderer.on('acp:event', (_e, ev: AcpEvent) => {
  if (ev.type === 'response') {
    const done = waiting.get(ev.token)
    waiting.delete(ev.token)
    done?.(ev.ok ? { ok: true, result: ev.result } : { ok: false, error: ev.error })
    return
  }
  if (ev.type === 'exit') {
    // Nothing more will arrive for this connection's requests.
    for (const [t, done] of waiting) if (pendingConn.get(t) === ev.connId) {
      waiting.delete(t)
      done({ ok: false, error: { code: -32099, message: 'kiro-cli acp exited' } })
    }
  }
  for (const l of listeners) l(ev)
})
const pendingConn = new Map<number, string>()

const api = {
  platform: process.platform,
  acp: {
    connect: (opts: ConnectOptions): Promise<string> => ipcRenderer.invoke('acp:connect', opts),
    request: (connId: string, method: string, params: unknown): Promise<RpcResult> =>
      new Promise((resolve) => {
        const t = ++token
        pendingConn.set(t, connId)
        waiting.set(t, (r) => {
          pendingConn.delete(t)
          resolve(r)
        })
        ipcRenderer.send('acp:request', connId, t, method, params)
      }),
    notify: (connId: string, method: string, params: unknown) => ipcRenderer.send('acp:notify', connId, method, params),
    respond: (connId: string, id: number | string, result: unknown, error?: RpcError) =>
      ipcRenderer.send('acp:respond', connId, id, result, error),
    disconnect: (connId: string): Promise<void> => ipcRenderer.invoke('acp:disconnect', connId),
    log: (connId: string): Promise<{ t: number; dir: 'in' | 'out'; msg: unknown }[]> =>
      ipcRenderer.invoke('acp:log', connId),
    onEvent: (cb: (e: AcpEvent) => void) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    }
  },
  cli: {
    info: (): Promise<CliInfo> => ipcRenderer.invoke('cli:info'),
    run: (args: string[], cwd?: string): Promise<RpcResult<CliRunResult>> => ipcRenderer.invoke('cli:run', args, cwd)
  },
  prefs: {
    get: (): Promise<Prefs> => ipcRenderer.invoke('prefs:get'),
    set: (patch: Partial<Prefs>): Promise<Prefs> => ipcRenderer.invoke('prefs:set', patch),
    /** Changes a project's main folder from `from` to `to`, applying `patch` to it. */
    moveWorkspace: (from: string, to: string, patch: WorkspacePatch): Promise<RpcResult<Prefs>> => ipcRenderer.invoke('prefs:moveWorkspace', from, to, patch)
  },
  fs: {
    kiroTree: (cwd: string | null): Promise<{ global: KiroTree; workspace: KiroTree | null }> =>
      ipcRenderer.invoke('fs:kiroTree', cwd),
    read: (p: string): Promise<RpcResult<string>> => ipcRenderer.invoke('fs:read', p),
    write: (p: string, content: string): Promise<RpcResult<null>> => ipcRenderer.invoke('fs:write', p, content),
    trash: (p: string): Promise<RpcResult<null>> => ipcRenderer.invoke('fs:trash', p),
    workspaceFiles: (cwd: string): Promise<string[]> => ipcRenderer.invoke('fs:workspaceFiles', cwd),
    /** Which of `paths` are not existing folders. */
    missingFolders: (paths: string[]): Promise<string[]> => ipcRenderer.invoke('fs:missingFolders', paths),
    globalDir: (): Promise<string> => ipcRenderer.invoke('fs:globalDir'),
    pathForFile: (f: File): string => webUtils.getPathForFile(f),
    extractText: (p: string): Promise<RpcResult<{ text: string; truncated: boolean } | null>> => ipcRenderer.invoke('fs:extractText', p)
  },
  dialog: {
    pickFolder: (): Promise<string | null> => ipcRenderer.invoke('dialog:pickFolder'),
    pickFile: (filters?: { name: string; extensions: string[] }[]): Promise<string | null> =>
      ipcRenderer.invoke('dialog:pickFile', filters),
    saveText: (name: string, content: string): Promise<string | null> =>
      ipcRenderer.invoke('dialog:saveText', name, content)
  },
  shell: {
    openExternal: (url: string): Promise<void> => ipcRenderer.invoke('shell:openExternal', url),
    reveal: (p: string): Promise<void> => ipcRenderer.invoke('shell:reveal', p)
  },
  computer: {
    server: (): Promise<McpServerSpec | null> => ipcRenderer.invoke('computer:server'),
    status: (): Promise<ComputerStatus> => ipcRenderer.invoke('computer:status'),
    request: (kind: 'accessibility' | 'screen'): Promise<void> => ipcRenderer.invoke('computer:request', kind)
  },
  pty: {
    spawn: (opts: PtySpawnOptions): Promise<RpcResult<string>> => ipcRenderer.invoke('pty:spawn', opts),
    write: (id: string, data: string) => ipcRenderer.send('pty:write', id, data),
    resize: (id: string, cols: number, rows: number) => ipcRenderer.send('pty:resize', id, cols, rows),
    kill: (id: string) => ipcRenderer.send('pty:kill', id),
    onData: (cb: (p: { id: string; data: string }) => void) => on('pty:data', cb),
    onExit: (cb: (p: { id: string; code: number }) => void) => on('pty:exit', cb)
  },
  employee: {
    list: (): Promise<RpcResult<Employee[]>> => ipcRenderer.invoke('employee:list'),
    // Both answer with an event, in order with the live updates. transcript also
    // subscribes this window to the work session until unwatch.
    chat: (id: string): Promise<RpcResult<void>> => ipcRenderer.invoke('employee:chat', id),
    transcript: (id: string): Promise<RpcResult<void>> => ipcRenderer.invoke('employee:transcript', id),
    unwatch: (id: string): Promise<RpcResult<void>> => ipcRenderer.invoke('employee:unwatch', id),
    /** `token` names this hire for cancelCreate. */
    create: (input: CreateInput, token: string): Promise<RpcResult<Employee>> => ipcRenderer.invoke('employee:create', input, token),
    cancelCreate: (token: string): Promise<RpcResult<void>> => ipcRenderer.invoke('employee:cancelCreate', token),
    send: (id: string, text: string): Promise<RpcResult<void>> => ipcRenderer.invoke('employee:send', id, text),
    confirm: (id: string, options: ConfirmOptions): Promise<RpcResult<Employee>> => ipcRenderer.invoke('employee:confirm', id, options),
    pause: (id: string): Promise<RpcResult<Employee>> => ipcRenderer.invoke('employee:pause', id),
    resume: (id: string): Promise<RpcResult<Employee>> => ipcRenderer.invoke('employee:resume', id),
    stop: (id: string): Promise<RpcResult<Employee>> => ipcRenderer.invoke('employee:stop', id),
    /** Stops the reply being written in the side chat. */
    stopReply: (id: string): Promise<RpcResult<void>> => ipcRenderer.invoke('employee:stopReply', id),
    remove: (id: string): Promise<RpcResult<void>> => ipcRenderer.invoke('employee:remove', id),
    openWindow: (id: string): Promise<RpcResult<void>> => ipcRenderer.invoke('employee:openWindow', id),
    showInMain: (id: string): Promise<RpcResult<void>> => ipcRenderer.invoke('employee:showInMain', id),
    /** Keeps the calling employee window on top. */
    setPinned: (on: boolean): Promise<RpcResult<void>> => ipcRenderer.invoke('employee:setPinned', on),
    onEvent: (cb: (e: EmployeeEvent) => void) => on('employee:event', cb),
    onShow: (cb: (id: string) => void) => on('employee:show', cb)
  },
  onMenu: (cb: (a: MenuAction) => void) => on('menu', cb)
}

export type KiroApi = typeof api

contextBridge.exposeInMainWorld('kiro', api)
