// The small chat window of one digital employee (hash #employee=<id>).

import { AppWindow, Pin, PinOff } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Toasts, useTheme } from '../App'
import { EmployeeChat } from '../components/EmployeeChat'
import { EmployeeControls, StatusPill } from '../components/EmployeeControls'
import { Spinner } from '../components/ui'
import { api } from '../lib/api'
import { clockText, reasonText, startEmployees } from '../lib/employees'
import { useLang, useT } from '../lib/i18n'
import { set, useStore } from '../lib/store'

export function EmployeeWindow({ id }: { id: string }) {
  const t = useT()
  const lang = useLang()
  const ready = useStore((s) => !!s.prefs)
  const loaded = useStore((s) => s.employeesLoaded)
  const e = useStore((s) => s.employees.find((x) => x.id === id))
  const [pinned, setPinned] = useState(true)
  useTheme()

  useEffect(() => {
    const loadPrefs = () => void api.prefs.get().then((prefs) => set({ prefs }))
    loadPrefs()
    startEmployees()
    // The language or theme may have been changed in the main window.
    window.addEventListener('focus', loadPrefs)
    return () => window.removeEventListener('focus', loadPrefs)
  }, [])

  useEffect(() => {
    document.title = e?.name || 'Super Claude'
  }, [e?.name])

  if (!ready) return null
  const status = e?.run
    ? (e.run.step ?? reasonText(e.run.reason, t))
    : e?.waitingForComputer && e.phase === 'active'
      ? t('Waiting for the computer…')
      : e?.phase === 'active' && e.nextCheckAt
        ? t('Next check {time}', { time: clockText(e.nextCheckAt, lang) })
        : ''

  return (
    <div className={`emp-window platform-${api.platform}`}>
      <div className="emp-window-head drag">
        <span className="header-title grow">{e?.name}</span>
        <button
          className={`icon-btn sm ${pinned ? 'active' : ''}`}
          title={pinned ? t('Stop keeping on top') : t('Keep on top')}
          onClick={() => {
            setPinned(!pinned)
            void api.employee.setPinned(!pinned)
          }}
        >
          {pinned ? <Pin size={13} /> : <PinOff size={13} />}
        </button>
        <button className="icon-btn sm" title={t('Open in main window')} onClick={() => void api.employee.showInMain(id)}>
          <AppWindow size={13} />
        </button>
      </div>
      {e ? (
        <>
          <div className="emp-window-bar">
            <StatusPill e={e} />
            <span className="emp-window-status ellipsis muted small" title={status}>
              {status}
            </span>
            <div className="emp-window-actions">
              <EmployeeControls e={e} />
            </div>
          </div>
          <EmployeeChat e={e} />
        </>
      ) : loaded ? (
        <div className="empty muted">{t('This digital employee no longer exists.')}</div>
      ) : (
        <div className="empty">
          <Spinner />
        </div>
      )}
      <Toasts />
    </div>
  )
}
