import {
  BriefcaseBusiness,
  ChevronRight,
  Copy,
  Folder,
  FolderOpen,
  FolderPlus,
  MoreHorizontal,
  PanelLeftClose,
  Pencil,
  Pin,
  PinOff,
  RefreshCw,
  Settings,
  Settings2,
  ShieldAlert,
  SquarePen,
  SquareTerminal,
  Trash2,
  UserRound,
  X
} from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { ApprovalPreset, WorkspacePref } from '../../../shared/ipc'
import { extraFolders, type WorkspacePatch } from '../../../shared/workspace'
import { api, basename, relTime } from '../lib/api'
import { deleteSession, loadSession, moveProject, newChat, refreshList, removeWorkspace, renameSession, setTrust, updateWorkspace } from '../lib/client'
import { employeeSessions, needsUser } from '../lib/employees'
import { get, set, toast, useStore, type SessionSummary } from '../lib/store'
import { pickWorkspace } from '../views/ChatView'
import { Dropdown, Field, Modal, Seg, Spinner, Switch } from './ui'
import { useT } from '../lib/i18n'

function SessionRow({ cwd, s, untrusted }: { cwd: string; s: SessionSummary; untrusted: boolean }) {
  const t = useT()
  const active = useStore((st) => st.activeSessionId === s.sessionId && st.view === 'chat')
  const live = useStore((st) => st.sessions[s.sessionId])
  const [editing, setEditing] = useState(false)
  const [title, setTitle] = useState('')
  const [menu, setMenu] = useState(false)
  const name = live?.title || s.title || t('Untitled session')
  return (
    <div className={`sess ${active ? 'active' : ''} ${menu ? 'menu-open' : ''}`} onClick={() => !editing && loadSession(cwd, s.sessionId)} title={s.sessionId}>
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
              fixed
              onOpenChange={setMenu}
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
                // Its history has to be complete, and an employee cannot work in an untrusted workspace.
                ...(untrusted || live?.running
                  ? []
                  : [
                      {
                        key: 'hire',
                        label: t('Hand to a digital employee…'),
                        icon: <BriefcaseBusiness size={13} />,
                        onSelect: () => set({ view: 'employees', hireFrom: { cwd, sessionId: s.sessionId, title: live?.title || s.title || '' } })
                      }
                    ]),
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

function WorkspaceGroup({ ws }: { ws: WorkspacePref }) {
  const t = useT()
  const { path, name, trust } = ws
  const list = useStore((s) => s.lists[path])
  const current = useStore((s) => s.activeCwd === path)
  const employees = useStore((s) => s.employees)
  const [open, setOpen] = useState(current)
  const [showAll, setShowAll] = useState(false)
  const [menu, setMenu] = useState(false)
  const [settings, setSettings] = useState(false)

  useEffect(() => {
    if (current) setOpen(true)
  }, [current])
  useEffect(() => {
    if (open && !list) refreshList(path)
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  // Digital employee sessions are shown with their employee.
  const hidden = employeeSessions(employees)
  const items = (list?.items || []).filter((s) => !hidden.has(s.sessionId))
  const shown = showAll ? items : items.slice(0, 8)
  return (
    <div className="ws">
      <div
        className={`ws-head ${current ? 'current' : ''} ${menu ? 'menu-open' : ''}`}
        onClick={() => {
          setOpen(!open)
          set({ activeCwd: path, view: 'chat' })
          if (!current) set({ activeSessionId: null })
        }}
      >
        <ChevronRight size={13} style={{ transform: open ? 'rotate(90deg)' : undefined, transition: '0.12s', flex: 'none' }} />
        <Folder size={14} style={{ flex: 'none' }} />
        <span className="grow ellipsis" title={[path, ...extraFolders(ws).map((f) => `+ ${f}`)].join('\n')}>
          {name}
        </span>
        {ws.pinned && <Pin size={11} style={{ color: 'var(--fg-3)', flex: 'none' }} />}
        {trust === 'untrusted' && <ShieldAlert size={13} style={{ color: 'var(--warn)' }} />}
        <span className="ws-actions" onClick={(e) => e.stopPropagation()}>
          <button className="icon-btn sm" title={t('New chat here')} onClick={() => newChat(path)}>
            <SquarePen size={13} />
          </button>
          <Dropdown
            fixed
            width={220}
            onOpenChange={setMenu}
            entries={() => [
              { key: 'settings', label: t('Project settings…'), icon: <Settings2 size={13} />, onSelect: () => setSettings(true) },
              {
                key: 'pin',
                label: ws.pinned ? t('Unpin') : t('Pin to top'),
                icon: ws.pinned ? <PinOff size={13} /> : <Pin size={13} />,
                onSelect: () => updateWorkspace(path, { pinned: !ws.pinned })
              },
              { key: 'reveal', label: t('Show in Finder'), icon: <FolderOpen size={13} />, onSelect: () => api.shell.reveal(path) },
              {
                key: 'copy',
                label: t('Copy path'),
                icon: <Copy size={13} />,
                onSelect: () => navigator.clipboard.writeText(path).then(() => toast(t('Copied')))
              },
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
      {settings && <ProjectSettings ws={ws} onClose={() => setSettings(false)} />}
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
            <SessionRow key={s.sessionId} cwd={path} s={s} untrusted={trust === 'untrusted'} />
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

type Inherit<T> = T | 'inherit'

/** One folder of a project, in its settings. */
function FolderRow({ path, label, missing, children }: { path: string; label?: string; missing: boolean; children: ReactNode }) {
  const t = useT()
  return (
    <div className="folder">
      <div className="grow">
        {label && <div className="small muted">{label}</div>}
        <div className="folder-path">
          <span className="mono">{path}</span>
          {missing && <span className="pill err">{t('Not found')}</span>}
        </div>
      </div>
      {children}
    </div>
  )
}

function ProjectSettings({ ws, onClose }: { ws: WorkspacePref; onClose: () => void }) {
  const t = useT()
  const [name, setName] = useState(ws.name)
  const [path, setPath] = useState(ws.path)
  const [extras, setExtras] = useState(() => extraFolders(ws))
  const [missing, setMissing] = useState<string[]>([])
  const [pinned, setPinned] = useState(!!ws.pinned)
  const [trusted, setTrusted] = useState(ws.trust !== 'untrusted')
  const [preset, setPreset] = useState<Inherit<ApprovalPreset>>(ws.approvalPreset ?? 'inherit')
  const [sandbox, setSandbox] = useState<Inherit<'default' | 'on' | 'off'>>(ws.sandbox ?? 'inherit')
  const moving = useRef(false)
  const folder = basename(path)
  // Its digital employees, which move along with the main folder.
  const employeeCount = useStore((s) => s.employees.filter((e) => e.cwd === ws.path).length)

  useEffect(() => {
    void api.fs.missingFolders([path, ...extras]).then(setMissing)
  }, [path, extras])

  const chooseMain = async () => {
    const dir = await api.dialog.pickFolder()
    if (!dir || dir === path) return
    const other = get().prefs?.workspaces.find((w) => w.path === dir && w.path !== ws.path)
    if (other) return toast(t('The project {name} already uses that folder.', { name: other.name }), 'warning')
    // A name that is still the folder's own follows it.
    if (name === folder) setName(basename(dir))
    setPath(dir)
    setExtras((x) => x.filter((f) => f !== dir))
  }
  const addFolder = async () => {
    const dir = await api.dialog.pickFolder()
    if (dir && dir !== path) setExtras((x) => (x.includes(dir) ? x : [...x, dir]))
  }

  const save = async () => {
    if (moving.current) return
    const patch: WorkspacePatch = {
      name,
      pinned,
      trust: trusted ? 'trusted' : 'untrusted',
      approvalPreset: preset === 'inherit' ? undefined : preset,
      sandbox: sandbox === 'inherit' ? undefined : sandbox,
      extraFolders: extras
    }
    if (path === ws.path) return updateWorkspace(ws.path, patch, onClose)
    // Stays open when the folder is not changed after all.
    moving.current = true
    const moved = await moveProject(ws.path, path, patch)
    moving.current = false
    if (moved) onClose()
  }
  return (
    <Modal
        title={t('Project settings')}
        width={560}
        onClose={onClose}
        footer={
          <>
            <button className="btn sm" onClick={onClose}>
              {t('Cancel')}
            </button>
            <button className="btn sm accent" onClick={save}>
              {t('Save')}
            </button>
          </>
        }
      >
        <div className="panel">
          <Field label={t('Name')} desc={t('Shown in the sidebar. Leave empty to use the folder name.')}>
            <input
              className="input"
              style={{ width: 200 }}
              autoFocus
              value={name}
              placeholder={folder}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && save()}
            />
          </Field>
          <div className="field folders">
            <div className="field-label">{t('Folders')}</div>
            <div className="field-desc">
              {t('The agent starts in the main folder and can read and write in all of them. Each folder’s .kiro settings (hooks, agents, MCP servers, steering) load too and follow this project’s trust. Changing folders restarts the agent.')}
            </div>
            <FolderRow label={t('Main folder')} path={path} missing={missing.includes(path)}>
              <button className="btn sm" onClick={chooseMain}>
                {t('Change…')}
              </button>
              <button className="btn sm" onClick={() => api.shell.reveal(path)}>
                {t('Show in Finder')}
              </button>
            </FolderRow>
            {path !== ws.path && <div className="field-desc">{t('Sessions from the old folder stay in this project and continue in the new one.')}</div>}
            {path !== ws.path && employeeCount > 0 && <div className="field-desc">{t('Digital employees moving to the new folder with it: {n}', { n: employeeCount })}</div>}
            {extras.map((f) => (
              <FolderRow key={f} path={f} missing={missing.includes(f)}>
                <button className="icon-btn sm" title={t('Show in Finder')} onClick={() => api.shell.reveal(f)}>
                  <FolderOpen size={13} />
                </button>
                <button className="icon-btn sm" title={t('Remove')} onClick={() => setExtras((x) => x.filter((y) => y !== f))}>
                  <X size={13} />
                </button>
              </FolderRow>
            ))}
            <button className="btn sm" onClick={addFolder}>
              <FolderPlus size={13} /> {t('Add folder…')}
            </button>
          </div>
          <Field label={t('Pin to top')}>
            <Switch on={pinned} onChange={setPinned} />
          </Field>
          <Field label={t('Trust this workspace')} desc={t('Load its hooks, agents and MCP servers. Changing this restarts the agent for this project.')}>
            <Switch on={trusted} onChange={setTrusted} />
          </Field>
          <Field label={t('Approval policy for new sessions')} desc={t('Overrides the global setting for this project.')}>
            <Seg
              value={preset}
              onChange={setPreset}
              options={[
                { value: 'inherit', label: t('Global') },
                { value: 'ask', label: t('Ask') },
                { value: 'read', label: t('Read only') },
                { value: 'auto', label: t('Auto edit') },
                { value: 'full', label: t('Full access') }
              ]}
            />
          </Field>
          <Field label={t('Local command sandbox')} desc={t('Overrides the global setting for this project.')}>
            <Seg
              value={sandbox}
              onChange={setSandbox}
              options={[
                { value: 'inherit', label: t('Global') },
                { value: 'default', label: t('Default') },
                { value: 'on', label: t('On') },
                { value: 'off', label: t('Off') }
              ]}
            />
          </Field>
        </div>
    </Modal>
  )
}

export function Sidebar() {
  const t = useT()
  const workspaces = useStore((s) => s.prefs?.workspaces || [])
  const view = useStore((s) => s.view)
  const tab = useStore((s) => s.settingsTab)
  const activeCwd = useStore((s) => s.activeCwd)
  const waiting = useStore((s) => s.employees.filter(needsUser).length)
  const sorted = [...workspaces].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.lastOpened - a.lastOpened)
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
        <button className={`nav-item ${view === 'employees' ? 'active' : ''}`} onClick={() => set({ view: 'employees' })}>
          <BriefcaseBusiness size={15} /> {t('Digital employees')}
          <span className="spacer" />
          {waiting > 0 && (
            <span className="badge" title={t('{n} need you', { n: waiting })}>
              {waiting}
            </span>
          )}
        </button>
      </div>
      <div className="sidebar-scroll">
        <div className="menu-group" style={{ paddingLeft: 8 }}>
          {t('Workspaces')}
        </div>
        {sorted.length === 0 && <div className="muted small" style={{ padding: '6px 10px' }}>{t('Open a folder to start.')}</div>}
        {sorted.map((w) => (
          <WorkspaceGroup key={w.path} ws={w} />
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
