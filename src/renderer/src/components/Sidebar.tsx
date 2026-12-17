import {
  ChevronRight,
  Folder,
  FolderPlus,
  MoreHorizontal,
  PanelLeftClose,
  Pencil,
  RefreshCw,
  Settings,
  ShieldAlert,
  SquarePen,
  SquareTerminal,
  Trash2,
  UserRound
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { relTime } from '../lib/api'
import { deleteSession, loadSession, newChat, refreshList, removeWorkspace, renameSession, setTrust } from '../lib/client'
import { set, useStore, type SessionSummary } from '../lib/store'
import { pickWorkspace } from '../views/ChatView'
import { Dropdown, Spinner } from './ui'
import { useT } from '../lib/i18n'

function SessionRow({ cwd, s }: { cwd: string; s: SessionSummary }) {
  const t = useT()
  const active = useStore((st) => st.activeSessionId === s.sessionId && st.view === 'chat')
  const live = useStore((st) => st.sessions[s.sessionId])
  const [editing, setEditing] = useState(false)
  const [title, setTitle] = useState('')
  const name = live?.title || s.title || t('Untitled session')
  return (
    <div className={`sess ${active ? 'active' : ''}`} onClick={() => !editing && loadSession(cwd, s.sessionId)} title={s.sessionId}>
      {editing ? (
        <input
          className="input"
          autoFocus
          value={title}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => setEditing(false)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              renameSession(s.sessionId, title.trim())
              setEditing(false)
            }
            if (e.key === 'Escape') setEditing(false)
          }}
        />
      ) : (
        <>
          <span className="grow ellipsis">{name}</span>
          {live?.running ? <Spinner size={11} /> : <span className="time">{relTime(s.updatedAt)}</span>}
          <span className="sess-actions" onClick={(e) => e.stopPropagation()}>
            <Dropdown
              align="right"
              entries={[
                {
                  key: 'rename',
                  label: t('Rename'),
                  icon: <Pencil size={13} />,
                  onSelect: () => {
                    setTitle(name)
                    setEditing(true)
                  }
                },
                {
                  key: 'delete',
                  label: t('Delete'),
                  danger: true,
                  icon: <Trash2 size={13} />,
                  onSelect: () => confirm(t('Delete "{name}" permanently?', { name })) && deleteSession(cwd, s.sessionId)
                }
              ]}
              trigger={(_o, toggle) => (
                <button className="icon-btn sm" onClick={toggle}>
                  <MoreHorizontal size={13} />
                </button>
              )}
            />
          </span>
        </>
      )}
    </div>
  )
}

function WorkspaceGroup({ path, name, trust }: { path: string; name: string; trust: string }) {
  const t = useT()
  const list = useStore((s) => s.lists[path])
  const current = useStore((s) => s.activeCwd === path)
  const [open, setOpen] = useState(current)
  const [showAll, setShowAll] = useState(false)

  useEffect(() => {
    if (current) setOpen(true)
  }, [current])
  useEffect(() => {
    if (open && !list) refreshList(path)
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  const items = list?.items || []
  const shown = showAll ? items : items.slice(0, 8)
  return (
    <div className="ws">
      <div
        className={`ws-head ${current ? 'current' : ''}`}
        onClick={() => {
          setOpen(!open)
          set({ activeCwd: path, view: 'chat' })
          if (!current) set({ activeSessionId: null })
        }}
        title={path}
      >
        <ChevronRight size={13} style={{ transform: open ? 'rotate(90deg)' : undefined, transition: '0.12s', flex: 'none' }} />
        <Folder size={14} style={{ flex: 'none' }} />
        <span className="grow ellipsis">{name}</span>
        {trust === 'untrusted' && <ShieldAlert size={13} style={{ color: 'var(--warn)' }} />}
        <span className="ws-actions" onClick={(e) => e.stopPropagation()}>
          <button className="icon-btn sm" title={t('New chat here')} onClick={() => newChat(path)}>
            <SquarePen size={13} />
          </button>
          <Dropdown
            align="right"
            width={220}
            entries={[
              { key: 'refresh', label: t('Refresh sessions'), icon: <RefreshCw size={13} />, onSelect: () => refreshList(path) },
              {
                key: 'trust',
                label: trust === 'untrusted' ? t('Trust this workspace') : t('Mark as untrusted'),
                desc: trust === 'untrusted' ? t('Load its hooks, agents and MCP servers') : t('Skip workspace hooks, agents and MCP'),
                icon: <ShieldAlert size={13} />,
                onSelect: () => setTrust(path, trust === 'untrusted' ? 'trusted' : 'untrusted')
              },
              { key: 'remove', label: t('Remove from list'), danger: true, icon: <Trash2 size={13} />, onSelect: () => removeWorkspace(path) }
            ]}
            trigger={(_o, toggle) => (
              <button className="icon-btn sm" onClick={toggle}>
                <MoreHorizontal size={13} />
              </button>
            )}
          />
        </span>
      </div>
      {open && (
        <div>
          {list?.loading && !items.length && (
            <div className="sess muted">
              <Spinner size={11} /> {t('Loading…')}
            </div>
          )}
          {list?.error && !items.length && (
            <div className="sess muted small" title={list.error}>
              {t('Sessions unavailable')}
            </div>
          )}
          {!list?.loading && !list?.error && items.length === 0 && <div className="sess muted small">{t('No sessions yet')}</div>}
          {shown.map((s) => (
            <SessionRow key={s.sessionId} cwd={path} s={s} />
          ))}
          {items.length > 8 && (
            <div className="sess muted small" onClick={() => setShowAll(!showAll)}>
              {showAll ? t('Show less') : t('Show {n} more', { n: items.length - 8 })}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export function Sidebar() {
  const t = useT()
  const workspaces = useStore((s) => s.prefs?.workspaces || [])
  const view = useStore((s) => s.view)
  const tab = useStore((s) => s.settingsTab)
  const activeCwd = useStore((s) => s.activeCwd)
  const sorted = [...workspaces].sort((a, b) => b.lastOpened - a.lastOpened)
  return (
    <aside className="sidebar">
      <div className="sidebar-top drag">
        <button className="icon-btn" title={t('Hide sidebar (⌘B)')} onClick={() => set({ sidebar: false })}>
          <PanelLeftClose size={16} />
        </button>
      </div>
      <div style={{ padding: '0 8px 4px' }}>
        <button className="nav-item" onClick={() => (activeCwd ? newChat(activeCwd) : pickWorkspace())}>
          <SquarePen size={15} /> {t('New chat')}
          <span className="spacer" />
          <span className="kbd">⌘N</span>
        </button>
        <button className="nav-item" onClick={pickWorkspace}>
          <FolderPlus size={15} /> {t('Open folder…')}
        </button>
      </div>
      <div className="sidebar-scroll">
        <div className="menu-group" style={{ paddingLeft: 8 }}>
          {t('Workspaces')}
        </div>
        {sorted.length === 0 && <div className="muted small" style={{ padding: '6px 10px' }}>{t('Open a folder to start.')}</div>}
        {sorted.map((w) => (
          <WorkspaceGroup key={w.path} path={w.path} name={w.name} trust={w.trust} />
        ))}
      </div>
      <div className="sidebar-bottom">
        <button className={`nav-item ${view === 'terminal' ? 'active' : ''}`} onClick={() => set({ view: view === 'terminal' ? 'chat' : 'terminal' })}>
          <SquareTerminal size={15} /> {t('Terminal')}
        </button>
        <button className={`nav-item ${view === 'settings' && tab === 'account' ? 'active' : ''}`} onClick={() => set({ view: 'settings', settingsTab: 'account' })}>
          <UserRound size={15} /> {t('Account')}
        </button>
        <button className={`nav-item ${view === 'settings' && tab !== 'account' ? 'active' : ''}`} onClick={() => set(view === 'settings' && tab !== 'account' ? { view: 'chat' } : { view: 'settings', settingsTab: 'general' })}>
          <Settings size={15} /> {t('Settings')}
          <span className="spacer" />
          <span className="kbd">⌘,</span>
        </button>
      </div>
    </aside>
  )
}
