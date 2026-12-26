import { AlertTriangle, CheckCircle2, ExternalLink, Info, PanelLeftOpen, XCircle } from 'lucide-react'
import { useEffect } from 'react'
import { InspectorDrawer } from './components/Inspector'
import { Palette } from './components/Palette'
import { Sidebar } from './components/Sidebar'
import { Modal } from './components/ui'
import { api } from './lib/api'
import { answerUrlRequest, newChat, startEventLoop } from './lib/client'
import { openEmployee, startEmployees } from './lib/employees'
import { get, set, useStore } from './lib/store'
import { ChatView, pickWorkspace } from './views/ChatView'
import { EmployeesView } from './views/EmployeesView'
import { SettingsView } from './views/SettingsView'
import { TerminalView } from './views/TerminalView'
import { useLang, useT } from './lib/i18n'

export function useTheme() {
  const theme = useStore((s) => s.prefs?.theme || 'system')
  const fontSize = useStore((s) => s.prefs?.fontSize || 14)
  const lang = useLang()
  useEffect(() => {
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en'
  }, [lang])
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      const dark = theme === 'dark' || (theme === 'system' && mq.matches)
      document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    }
    apply()
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [theme])
  useEffect(() => {
    document.documentElement.style.setProperty('--fs', `${fontSize}px`)
  }, [fontSize])
}

export function Toasts() {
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
  useTheme()

  useEffect(() => {
    startEventLoop()
    startEmployees()
    ;(async () => {
      const prefs = await api.prefs.get()
      const recent = [...prefs.workspaces].sort((a, b) => b.lastOpened - a.lastOpened)[0]
      set({ prefs, activeCwd: recent?.path || null })
      // A new window opened from an employee's small window.
      const shown = /^#show=([\w-]+)$/.exec(window.location.hash)?.[1]
      if (shown) openEmployee(shown)
      set({ cli: await api.cli.info() })
    })()
    const offShow = api.employee.onShow(openEmployee)
    const offMenu = api.onMenu((a) => {
      if (a === 'new-chat') {
        const cwd = get().activeCwd
        cwd ? newChat(cwd) : pickWorkspace()
      } else if (a === 'open-workspace') pickWorkspace()
      else if (a === 'settings') set({ view: get().view === 'settings' ? 'chat' : 'settings' })
      else if (a === 'command-palette') set({ palette: !get().palette })
      else if (a === 'toggle-sidebar') set({ sidebar: !get().sidebar })
    })
    return () => {
      offShow()
      offMenu()
    }
  }, [])

  if (!ready) return null
  return (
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
            {view === 'settings' ? <SettingsView /> : view === 'employees' ? <EmployeesView /> : <ChatView />}
          </div>
          <TerminalView visible={view === 'terminal'} />
          {inspector && view === 'chat' && <InspectorDrawer kind={inspector} />}
        </div>
      </main>
      {palette && <Palette />}
      <UrlRequests />
      <Toasts />
    </div>
  )
}
