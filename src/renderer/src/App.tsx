import { AlertTriangle, CheckCircle2, ExternalLink, Info, PanelLeftOpen, XCircle } from 'lucide-react'
import { useEffect } from 'react'
import { SkinBackdrop } from './components/SkinBackdrop'
import { ChromeOver } from './skins/Chrome'
import { useClickBursts } from './skins/effects'
import { skinArt } from './lib/skinArt'
import { skinOf } from './lib/skins'
import { InspectorDrawer } from './components/Inspector'
import { Palette } from './components/Palette'
import { Sidebar } from './components/Sidebar'
import { Modal } from './components/ui'
import { api } from './lib/api'
import { answerUrlRequest, newChat, startEventLoop } from './lib/client'
import { get, set, useStore } from './lib/store'
import { ChatView, pickWorkspace } from './views/ChatView'
import { SettingsView } from './views/SettingsView'
import { TerminalView } from './views/TerminalView'
import { useLang, useT } from './lib/i18n'

function useTheme() {
  const theme = useStore((s) => s.prefs?.theme || 'system')
  const skin = skinOf(useStore((s) => s.prefs?.skin))
  const fontSize = useStore((s) => s.prefs?.fontSize || 14)
  const lang = useLang()
  useEffect(() => {
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en'
  }, [lang])
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const root = document.documentElement
    const apply = () => {
      // A skin brings its own tone; the theme switch only applies without one.
      const dark = skin.id !== 'none' ? skin.tone === 'dark' : theme === 'dark' || (theme === 'system' && mq.matches)
      root.dataset.theme = dark ? 'dark' : 'light'
    }
    if (skin.id === 'none') delete root.dataset.skin
    else root.dataset.skin = skin.id
    apply()
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [theme, skin.id])
  useEffect(() => {
    api.window.vibrancy(!!skin.vibrancy).then((on) => {
      if (on) document.documentElement.dataset.vibrancy = ''
      else delete document.documentElement.dataset.vibrancy
    })
  }, [skin.vibrancy])
  useEffect(() => {
    document.documentElement.style.setProperty('--fs', `${fontSize}px`)
  }, [fontSize])
}

function Toasts() {
  const toasts = useStore((s) => s.toasts)
  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.level}`}>
          {t.level === 'error' ? (
            <XCircle size={15} style={{ color: 'var(--err)', flex: 'none' }} />
          ) : t.level === 'warning' ? (
            <AlertTriangle size={15} style={{ color: 'var(--warn)', flex: 'none' }} />
          ) : (
            <CheckCircle2 size={15} style={{ color: 'var(--ok)', flex: 'none' }} />
          )}
          <span>{t.text}</span>
        </div>
      ))}
    </div>
  )
}

function UrlRequests() {
  const t = useT()
  const reqs = useStore((s) => s.urlRequests)
  const r = reqs[0]
  if (!r) return null
  let host = r.url
  try {
    host = new URL(r.url).host
  } catch {}
  return (
    <Modal
      title={t('Open in browser?')}
      onClose={() => answerUrlRequest(r, false)}
      footer={
        <>
          <button className="btn" onClick={() => answerUrlRequest(r, false)}>
            {t('Cancel')}
          </button>
          <button className="btn accent" onClick={() => answerUrlRequest(r, true)}>
            <ExternalLink size={14} /> {t('Open {host}', { host })}
          </button>
        </>
      }
    >
      <div className="col">
        <div className="row">
          <Info size={15} />
          <span>{r.reason || t('Kiro needs you to finish a sign-in in your browser.')}</span>
        </div>
        <div className="mono small muted" style={{ wordBreak: 'break-all' }}>
          {host}
        </div>
      </div>
    </Modal>
  )
}

export function App() {
  const t = useT()
  const ready = useStore((s) => !!s.prefs)
  const view = useStore((s) => s.view)
  const sidebar = useStore((s) => s.sidebar)
  const inspector = useStore((s) => s.inspector)
  const palette = useStore((s) => s.palette)
  const skin = skinOf(useStore((s) => s.prefs?.skin))
  const skinMotion = useStore((s) => s.prefs?.skinMotion ?? true)
  useTheme()
  useClickBursts(skin.id, skinMotion)

  useEffect(() => {
    startEventLoop()
    ;(async () => {
      const prefs = await api.prefs.get()
      const recent = [...prefs.workspaces].sort((a, b) => b.lastOpened - a.lastOpened)[0]
      set({ prefs, activeCwd: recent?.path || null })
      set({ cli: await api.cli.info() })
    })()
    return api.onMenu((a) => {
      if (a === 'new-chat') {
        const cwd = get().activeCwd
        cwd ? newChat(cwd) : pickWorkspace()
      } else if (a === 'open-workspace') pickWorkspace()
      else if (a === 'settings') set({ view: get().view === 'settings' ? 'chat' : 'settings' })
      else if (a === 'command-palette') set({ palette: !get().palette })
      else if (a === 'toggle-sidebar') set({ sidebar: !get().sidebar })
    })
  }, [])

  if (!ready) return null
  return (
    <div className="skin-root">
    <div className="skin-window">
    {skin.id !== 'none' && <SkinBackdrop key={skin.id} particles={skin.particles} motion={skinMotion} art={skinArt(skin.id)} />}
    <div className={`app platform-${api.platform} ${sidebar ? '' : 'sidebar-hidden'}`}>
      {sidebar && <Sidebar />}
      <main className="main">
        {!sidebar && (
          <button className="icon-btn" style={{ position: 'absolute', top: 11, left: api.platform === 'darwin' ? 80 : 10, zIndex: 5 }} onClick={() => set({ sidebar: true })} title={t('Show sidebar (⌘B)')}>
            <PanelLeftOpen size={16} />
          </button>
        )}
        <div className="content-row">
          <div className="main" style={{ display: view === 'terminal' ? 'none' : 'flex' }}>
            {view === 'settings' ? <SettingsView /> : <ChatView />}
          </div>
          <TerminalView visible={view === 'terminal'} />
          {inspector && view === 'chat' && <InspectorDrawer kind={inspector} />}
        </div>
      </main>
      {palette && <Palette />}
      <UrlRequests />
      <Toasts />
    </div>
    </div>
    {skin.id !== 'none' && <ChromeOver skin={skin.id} />}
    </div>
  )
}
