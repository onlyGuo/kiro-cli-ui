import { app, BrowserWindow, desktopCapturer, dialog, ipcMain, Menu, nativeTheme, shell, systemPreferences, type MenuItemConstructorOptions } from 'electron'
import { statSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import type { AcpEvent, ComputerStatus, ConnectOptions, McpServerSpec, MenuAction, Prefs, PtySpawnOptions, RpcError, RpcResult } from '../shared/ipc'
import { moveWorkspace, patchWorkspace } from '../shared/workspace'
import { AcpConnection } from './acp'
import { extractText } from './extract'
import { cliInfo, loadShellPath, runCli } from './cli'
import { relocateEmployees, startEmployees, stopEmployees } from './employees'
import { globalKiroDir, kiroTree, listWorkspaceFiles, readKiroFile, writeKiroFile, assertAllowed } from './files'
import { getPrefs, setPrefs } from './prefs'
import { killAllPty, killPty, resizePty, spawnPty, writePty } from './pty'
import { devIcon, loadWindow, windowOptions } from './window'

// Lets tests run against an isolated profile.
if (process.env.SUPER_CLAUDE_USER_DATA) app.setPath('userData', process.env.SUPER_CLAUDE_USER_DATA)

let win: BrowserWindow | null = null
const conns = new Map<string, AcpConnection>()

function send(channel: string, payload: unknown) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
}

function createWindow(hash?: string) {
  const prefs = getPrefs()
  nativeTheme.themeSource = prefs.theme
  const w = new BrowserWindow({
    ...windowOptions(),
    width: 1320,
    height: 860,
    minWidth: 880,
    minHeight: 560,
    trafficLightPosition: { x: 16, y: 16 }
  })
  win = w
  // A reload drops renderer state, so drop the agent processes it owned.
  w.webContents.on('did-start-loading', () => closeAll())
  // So does closing it, even while employee windows stay open.
  w.on('closed', () => {
    if (win !== w) return
    win = null
    closeAll()
  })
  loadWindow(w, hash)
}

/** Brings up the main window on one digital employee. */
function showInMain(id: string) {
  if (!win || win.isDestroyed()) return createWindow(`show=${id}`)
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  send('employee:show', id)
}

function closeAll() {
  for (const c of conns.values()) c.close()
  conns.clear()
  killAllPty()
}

function menuAction(action: MenuAction) {
  return () => send('menu', action)
}

const MENU_ZH: Record<string, string> = {
  'About Super Claude': '关于 Super Claude',
  Services: '服务',
  'Hide Super Claude': '隐藏 Super Claude',
  'Hide Others': '隐藏其他',
  'Show All': '全部显示',
  'Quit Super Claude': '退出 Super Claude',
  File: '文件',
  'New Chat': '新对话',
  'Open Workspace…': '打开工作区…',
  'Settings…': '设置…',
  Close: '关闭',
  Quit: '退出',
  Edit: '编辑',
  Undo: '撤销',
  Redo: '重做',
  Cut: '剪切',
  Copy: '复制',
  Paste: '粘贴',
  'Select All': '全选',
  View: '视图',
  'Command Palette': '命令面板',
  'Toggle Sidebar': '显示/隐藏侧边栏',
  Reload: '重新加载',
  'Toggle Developer Tools': '开发者工具',
  'Actual Size': '实际大小',
  'Zoom In': '放大',
  'Zoom Out': '缩小',
  'Toggle Full Screen': '切换全屏',
  Window: '窗口',
  Minimize: '最小化',
  Zoom: '缩放',
  Help: '帮助',
  'Kiro CLI Documentation': 'Kiro CLI 文档',
  'Slash Commands Reference': '斜杠命令参考'
}

function menuLang(): 'zh' | 'en' {
  const l = getPrefs().language
  if (l === 'zh' || l === 'en') return l
  return app.getLocale().toLowerCase().startsWith('zh') ? 'zh' : 'en'
}

function buildMenu() {
  const isMac = process.platform === 'darwin'
  const zh = menuLang() === 'zh'
  const L = (s: string) => (zh ? MENU_ZH[s] ?? s : s)
  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' as const, label: L('About Super Claude') },
              { type: 'separator' as const },
              { role: 'services' as const, label: L('Services') },
              { type: 'separator' as const },
              { role: 'hide' as const, label: L('Hide Super Claude') },
              { role: 'hideOthers' as const, label: L('Hide Others') },
              { role: 'unhide' as const, label: L('Show All') },
              { type: 'separator' as const },
              { role: 'quit' as const, label: L('Quit Super Claude') }
            ]
          }
        ]
      : []),
    {
      label: L('File'),
      submenu: [
        { label: L('New Chat'), accelerator: 'CmdOrCtrl+N', click: menuAction('new-chat') },
        { label: L('Open Workspace…'), accelerator: 'CmdOrCtrl+O', click: menuAction('open-workspace') },
        { type: 'separator' },
        { label: L('Settings…'), accelerator: 'CmdOrCtrl+,', click: menuAction('settings') },
        { type: 'separator' },
        isMac ? { role: 'close', label: L('Close') } : { role: 'quit', label: L('Quit') }
      ]
    },
    {
      label: L('Edit'),
      submenu: [
        { role: 'undo', label: L('Undo') },
        { role: 'redo', label: L('Redo') },
        { type: 'separator' },
        { role: 'cut', label: L('Cut') },
        { role: 'copy', label: L('Copy') },
        { role: 'paste', label: L('Paste') },
        { role: 'selectAll', label: L('Select All') }
      ]
    },
    {
      label: L('View'),
      submenu: [
        { label: L('Command Palette'), accelerator: 'CmdOrCtrl+K', click: menuAction('command-palette') },
        { label: L('Toggle Sidebar'), accelerator: 'CmdOrCtrl+B', click: menuAction('toggle-sidebar') },
        { type: 'separator' },
        { role: 'reload', label: L('Reload') },
        { role: 'toggleDevTools', label: L('Toggle Developer Tools') },
        { type: 'separator' },
        { role: 'resetZoom', label: L('Actual Size') },
        { role: 'zoomIn', label: L('Zoom In') },
        { role: 'zoomOut', label: L('Zoom Out') },
        { type: 'separator' },
        { role: 'togglefullscreen', label: L('Toggle Full Screen') }
      ]
    },
    {
      label: L('Window'),
      submenu: [{ role: 'minimize', label: L('Minimize') }, ...(isMac ? [{ role: 'zoom' as const, label: L('Zoom') }] : []), { role: 'close', label: L('Close') }]
    },
    {
      role: 'help',
      label: L('Help'),
      submenu: [
        { label: L('Kiro CLI Documentation'), click: () => shell.openExternal('https://kiro.dev/docs/cli/') },
        { label: L('Slash Commands Reference'), click: () => shell.openExternal('https://kiro.dev/docs/reference/slash-commands/') }
      ]
    }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function rpcErr(e: unknown): RpcError {
  return { code: -32603, message: e instanceof Error ? e.message : String(e) }
}

function isDirectory(p: string): boolean {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

/** The built-in computer use MCP server (macOS). */
function computerServer(): McpServerSpec | null {
  if (process.platform !== 'darwin') return null
  return {
    name: 'computer',
    command: process.execPath,
    args: [join(import.meta.dirname, 'computer-mcp.js')],
    env: [
      { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
      { name: 'SUPER_CLAUDE_COMPUTER_MCP', value: '1' }
    ]
  }
}

function registerIpc() {
  // ---- ACP transport -------------------------------------------------------
  ipcMain.handle('acp:connect', (_e, opts: ConnectOptions) => {
    const conn = new AcpConnection(opts, (ev: AcpEvent) => {
      if (ev.type === 'exit') conns.delete(ev.connId)
      send('acp:event', ev)
    })
    conns.set(conn.id, conn)
    return conn.id
  })
  // Responses travel on the event channel, after the notifications that
  // preceded them on stdout. A separate invoke reply could overtake them.
  ipcMain.on('acp:request', (_e, connId: string, token: number, method: string, params: unknown) => {
    const reply = (r: RpcResult) => send('acp:event', { type: 'response', connId, token, ...r })
    const c = conns.get(connId)
    if (!c) return reply({ ok: false, error: { code: -32099, message: 'Not connected' } })
    c.request(method, params, reply)
  })
  ipcMain.on('acp:notify', (_e, connId: string, method: string, params: unknown) => {
    conns.get(connId)?.notify(method, params)
  })
  ipcMain.on('acp:respond', (_e, connId: string, id: number | string, result: unknown, error?: RpcError) => {
    conns.get(connId)?.respond(id, result, error)
  })
  ipcMain.handle('acp:disconnect', (_e, connId: string) => {
    conns.get(connId)?.close()
    conns.delete(connId)
  })
  ipcMain.handle('acp:log', (_e, connId: string) => conns.get(connId)?.log ?? [])

  // ---- CLI subcommands -----------------------------------------------------
  ipcMain.handle('cli:info', () => cliInfo())
  ipcMain.handle('cli:run', async (_e, args: string[], cwd?: string) => {
    try {
      return { ok: true, result: await runCli(args, cwd) }
    } catch (e) {
      return { ok: false, error: rpcErr(e) }
    }
  })

  // ---- Preferences ---------------------------------------------------------
  ipcMain.handle('prefs:get', () => getPrefs())
  ipcMain.handle('prefs:set', (_e, patch: Partial<Prefs>) => {
    const next = setPrefs(patch)
    if (patch.theme) nativeTheme.themeSource = patch.theme
    if (patch.language) buildMenu()
    return next
  })
  // Changes a project's main folder, with its other settings, and moves its
  // digital employees. One synchronous step here, so their scheduler never sees
  // prefs and employees disagree, or the new folder with the old trust.
  ipcMain.handle('prefs:moveWorkspace', (_e, from: unknown, to: unknown, patch: unknown): RpcResult<Prefs> => {
    try {
      if (typeof from !== 'string' || typeof to !== 'string' || typeof patch !== 'object' || !patch || 'path' in patch) throw new Error('Invalid arguments')
      if (!isAbsolute(to) || !isDirectory(to)) throw new Error('Choose an existing folder')
      const workspaces = moveWorkspace(getPrefs().workspaces, from, to).map((w) => (w.path === to ? patchWorkspace(w, patch) : w))
      const prefs = setPrefs({ workspaces })
      relocateEmployees(from, to)
      return { ok: true, result: prefs }
    } catch (e) {
      return { ok: false, error: rpcErr(e) }
    }
  })

  // ---- Files ---------------------------------------------------------------
  ipcMain.handle('fs:kiroTree', (_e, cwd: string | null) => ({
    global: kiroTree(globalKiroDir()),
    workspace: cwd ? kiroTree(join(cwd, '.kiro')) : null
  }))
  ipcMain.handle('fs:read', (_e, p: string) => {
    try {
      return { ok: true, result: readKiroFile(p) }
    } catch (e) {
      return { ok: false, error: rpcErr(e) }
    }
  })
  ipcMain.handle('fs:write', (_e, p: string, content: string) => {
    try {
      writeKiroFile(p, String(content))
      return { ok: true, result: null }
    } catch (e) {
      return { ok: false, error: rpcErr(e) }
    }
  })
  ipcMain.handle('fs:trash', async (_e, p: string) => {
    try {
      await shell.trashItem(assertAllowed(p))
      return { ok: true, result: null }
    } catch (e) {
      return { ok: false, error: rpcErr(e) }
    }
  })
  // Text of an Office file the user attached; the path comes from a drop or a picker.
  ipcMain.handle('fs:extractText', async (_e, p: string): Promise<RpcResult<{ text: string; truncated: boolean } | null>> => {
    try {
      if (typeof p !== 'string' || !isAbsolute(p)) throw new Error('Expected an absolute path')
      return { ok: true, result: await extractText(p) }
    } catch (e) {
      return { ok: false, error: rpcErr(e) }
    }
  })
  ipcMain.handle('fs:workspaceFiles', (_e, cwd: string) => listWorkspaceFiles(cwd))
  // Which of these project folders are gone.
  ipcMain.handle('fs:missingFolders', (_e, paths: unknown) => {
    if (!Array.isArray(paths) || !paths.every((p) => typeof p === 'string')) throw new Error('Invalid arguments')
    return paths.filter((p: string) => !isAbsolute(p) || !isDirectory(p))
  })
  ipcMain.handle('fs:globalDir', () => globalKiroDir())

  // ---- Dialogs and shell ---------------------------------------------------
  ipcMain.handle('dialog:pickFolder', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory', 'createDirectory'] })
    return r.canceled ? null : r.filePaths[0]
  })
  ipcMain.handle('dialog:pickFile', async (_e, filters?: Electron.FileFilter[]) => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openFile'], filters })
    return r.canceled ? null : r.filePaths[0]
  })
  ipcMain.handle('dialog:saveText', async (_e, defaultName: string, content: string) => {
    const r = await dialog.showSaveDialog(win!, { defaultPath: defaultName })
    if (r.canceled || !r.filePath) return null
    writeFileSync(r.filePath, String(content))
    return r.filePath
  })
  ipcMain.handle('shell:openExternal', (_e, url: string) => {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) return shell.openExternal(url)
  })
  // ---- Computer use ---------------------------------------------------------
  ipcMain.handle('computer:server', computerServer)
  ipcMain.handle('computer:status', (): ComputerStatus => {
    if (process.platform !== 'darwin') return { supported: false, accessibility: false, screen: 'unknown' }
    return {
      supported: true,
      accessibility: systemPreferences.isTrustedAccessibilityClient(false),
      screen: systemPreferences.getMediaAccessStatus('screen')
    }
  })
  ipcMain.handle('computer:request', async (_e, kind: 'accessibility' | 'screen') => {
    if (process.platform !== 'darwin') return
    if (kind === 'accessibility') {
      // Shows the system prompt the first time; afterwards open the pane.
      if (!systemPreferences.isTrustedAccessibilityClient(true)) {
        await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility')
      }
      return
    }
    // Asking for sources registers the app and shows the prompt the first time.
    await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } }).catch(() => {})
    if (systemPreferences.getMediaAccessStatus('screen') !== 'granted') {
      await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture')
    }
  })
  ipcMain.handle('shell:reveal', (_e, p: string) => {
    // Reveal only; never open, since paths may come from agent output.
    if (typeof p === 'string' && isAbsolute(p)) shell.showItemInFolder(p)
  })

  // ---- Terminal --------------------------------------------------------------
  ipcMain.handle('pty:spawn', (_e, opts: PtySpawnOptions) => {
    try {
      const id = spawnPty(
        opts,
        (id, data) => send('pty:data', { id, data }),
        (id, code) => send('pty:exit', { id, code })
      )
      return { ok: true, result: id }
    } catch (e) {
      return { ok: false, error: rpcErr(e) }
    }
  })
  ipcMain.on('pty:write', (_e, id: string, data: string) => writePty(id, data))
  ipcMain.on('pty:resize', (_e, id: string, cols: number, rows: number) => resizePty(id, cols, rows))
  ipcMain.on('pty:kill', (_e, id: string) => killPty(id))
}

app.whenReady().then(async () => {
  // The first instance of a profile runs its digital employees. Asked only once
  // ready: refused before that, Electron (45, macOS) never becomes ready.
  const primary = app.requestSingleInstanceLock()
  await loadShellPath()
  registerIpc()
  startEmployees({ computerServer, language: menuLang, showInMain }, primary)
  buildMenu()
  if (process.platform === 'darwin' && devIcon) app.dock?.setIcon(devIcon)
  createWindow()
  app.on('activate', () => {
    // Employee windows may be open without the main one.
    if (!win || win.isDestroyed()) createWindow()
    else if (win.isMinimized()) win.restore()
  })
})

app.on('window-all-closed', () => {
  closeAll()
  // Elsewhere closing every window quits, which also stops the employees.
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  closeAll()
  stopEmployees()
})
