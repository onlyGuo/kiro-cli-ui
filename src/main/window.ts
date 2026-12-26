// What every window of the app shares: a sandboxed local renderer.

import { app, nativeTheme, shell, type BrowserWindow, type BrowserWindowConstructorOptions } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

// Packaged builds get their icon from the app bundle. This path is for dev runs.
const iconPath = join(app.getAppPath(), 'resources', 'icon.png')
export const devIcon = existsSync(iconPath) ? iconPath : undefined

export function windowOptions(): BrowserWindowConstructorOptions {
  return {
    show: false,
    title: 'Super Claude',
    icon: devIcon,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#111113' : '#ffffff',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  }
}

/** Shows the window once painted, keeps it on the app's own page and loads it. */
export function loadWindow(w: BrowserWindow, hash?: string) {
  w.once('ready-to-show', () => w.show())

  // The renderer is local code only: never navigate it or open child windows.
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  w.webContents.on('will-navigate', (e, url) => {
    if (url !== w.webContents.getURL()) e.preventDefault()
  })

  if (process.env.ELECTRON_RENDERER_URL) w.loadURL(process.env.ELECTRON_RENDERER_URL + (hash ? `#${hash}` : ''))
  else w.loadFile(join(import.meta.dirname, '../renderer/index.html'), hash ? { hash } : undefined)
}
