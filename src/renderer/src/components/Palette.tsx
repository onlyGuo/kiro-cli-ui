import { BriefcaseBusiness, FolderOpen, MessageSquare, Settings, Slash, SquarePen, SquareTerminal } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { basename } from '../lib/api'
import { loadSession, newChat } from '../lib/client'
import { paletteEntries, runSlash } from '../lib/commands'
import { employeeSessions } from '../lib/employees'
import { activeSession, get, set, useStore } from '../lib/store'
import { pickWorkspace } from '../views/ChatView'
import { useT } from '../lib/i18n'

interface Entry {
  key: string
  label: string
  desc?: string
  icon: ReactNode
  run: () => void
}

export function Palette() {
  const t = useT()
  const [q, setQ] = useState('')
  const [sel, setSel] = useState(0)
  const lists = useStore((s) => s.lists)
  const employees = useStore((s) => s.employees)
  const session = useStore((s) => (s.activeSessionId ? s.sessions[s.activeSessionId] : null))
  const close = () => set({ palette: false })

  const entries = useMemo<Entry[]>(() => {
    const cwd = get().activeCwd
    const out: Entry[] = [
      { key: 'new', label: t('New chat'), icon: <SquarePen size={14} />, run: () => (cwd ? newChat(cwd) : pickWorkspace()) },
      { key: 'open', label: t('Open folder…'), icon: <FolderOpen size={14} />, run: pickWorkspace },
      { key: 'term', label: t('Terminal'), icon: <SquareTerminal size={14} />, run: () => set({ view: 'terminal' }) },
      { key: 'employees', label: t('Digital employees'), icon: <BriefcaseBusiness size={14} />, run: () => set({ view: 'employees' }) }
    ]
    for (const [id, label] of [
      ['general', t('General')],
      ['account', t('Account')],
      ['models', t('Models')],
      ['cli', t('CLI settings')],
      ['mcp', t('MCP servers')],
      ['agents', t('Agents')],
      ['files', t('Steering & skills')],
      ['permissions', t('Permissions')],
      ['diagnostics', t('Diagnostics')]
    ])
      out.push({ key: `s-${id}`, label: `${t('Settings')}: ${label}`, icon: <Settings size={14} />, run: () => set({ view: 'settings', settingsTab: id }) })
    if (session)
      for (const c of paletteEntries(session))
        out.push({
          key: `c-${c.name}`,
          label: `/${c.name}`,
          desc: t(c.description),
          icon: <Slash size={14} />,
          run: () => {
            const s = activeSession()
            if (!s) return
            if (c.hint) window.dispatchEvent(new CustomEvent('kiro:insert', { detail: `/${c.name} ` }))
            else runSlash(s, `/${c.name}`).then((handled) => !handled && window.dispatchEvent(new CustomEvent('kiro:insert', { detail: `/${c.name}` })))
          }
        })
    // Digital employee sessions are shown with their employee.
    const hidden = employeeSessions(employees)
    for (const [path, l] of Object.entries(lists))
      for (const s of l.items.filter((x) => !hidden.has(x.sessionId)))
        out.push({
          key: `x-${s.sessionId}`,
          label: s.title || t('Untitled session'),
          desc: basename(path),
          icon: <MessageSquare size={14} />,
          run: () => loadSession(path, s.sessionId)
        })
    return out
  }, [lists, employees, session, t])

  const shown = useMemo(() => {
    const ql = q.toLowerCase()
    return entries.filter((e) => !ql || e.label.toLowerCase().includes(ql) || e.desc?.toLowerCase().includes(ql)).slice(0, 60)
  }, [q, entries])

  useEffect(() => setSel(0), [q])

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal">
        <input
          className="palette-input"
          autoFocus
          placeholder={t('Search actions, commands and sessions')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') close()
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              setSel((i) => Math.min(i + 1, shown.length - 1))
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault()
              setSel((i) => Math.max(i - 1, 0))
            }
            if (e.key === 'Enter' && shown[sel]) {
              close()
              shown[sel].run()
            }
          }}
        />
        <div className="palette-list">
          {shown.map((e, i) => (
            <button
              key={e.key}
              className={`menu-item ${i === sel ? 'sel' : ''}`}
              onMouseEnter={() => setSel(i)}
              onClick={() => {
                close()
                e.run()
              }}
            >
              {e.icon}
              <span className="ellipsis" style={{ flex: 'none', maxWidth: '50%' }}>
                {e.label}
              </span>
              {e.desc && <span className="desc grow">{e.desc}</span>}
            </button>
          ))}
          {shown.length === 0 && <div className="menu-item muted">{t('No matches')}</div>}
        </div>
      </div>
    </div>
  )
}
