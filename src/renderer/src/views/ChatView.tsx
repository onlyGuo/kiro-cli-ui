import {
  Cable,
  CheckCircle2,
  Circle,
  CircleDot,
  Copy,
  Download,
  FolderOpen,
  GitBranch,
  Layers,
  ListChecks,
  LogIn,
  MoreHorizontal,
  Plug,
  RefreshCw,
  ScrollText,
  Sparkles,
  SquareTerminal,
  Trash2,
  Wrench
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { extraFolders } from '../../../shared/workspace'
import { Composer } from '../components/Composer'
import { Transcript } from '../components/Transcript'
import { Dropdown, Spinner } from '../components/ui'
import { UsageMeter } from '../components/UsageMeter'
import { api, basename } from '../lib/api'
import { authenticate, deleteSession, forkSession, newChat, reconnect, renameSession, respondPermission } from '../lib/client'
import { pendingPermissions, transcript } from '../lib/session'
import { openTerminal, set, toast, useStore } from '../lib/store'
import type { SessionState } from '../lib/types'
import { tk, useT } from '../lib/i18n'

export async function pickWorkspace() {
  const p = await api.dialog.pickFolder()
  if (p) await newChat(p)
}

const STARTERS = [
  { title: tk('Explain this codebase'), text: tk('Give me a tour of this codebase: its structure, main components and how they fit together.') },
  { title: tk('Find and fix a bug'), text: tk('Look for likely bugs in the recently changed files and propose fixes.') },
  { title: tk('Write tests'), text: tk('Find the least-tested module and add focused unit tests for it.') },
  { title: tk('Plan a feature'), text: '/plan ' }
]

function PlanPanel({ session }: { session: SessionState }) {
  const t = useT()
  const [userOpen, setOpen] = useState<boolean | null>(null)
  const plan = session.plan
  if (!plan?.length) return null
  const done = plan.filter((p) => p.status === 'completed').length
  // A finished plan folds to its header; click to see it again.
  const open = userOpen ?? done < plan.length
  return (
    <div style={{ padding: '0 24px' }}>
      <div className="plan">
        <div className="plan-head" onClick={() => setOpen(!open)}>
          <ListChecks size={14} />
          <b style={{ fontWeight: 500 }}>{t('Plan')}</b>
          <span className="muted small">
            {t('{done} of {total} done', { done, total: plan.length })}
          </span>
        </div>
        {open && (
          <div className="plan-list">
            {plan.map((p, i) => (
              <div key={i} className={`plan-entry ${p.status}`}>
                {p.status === 'completed' ? (
                  <CheckCircle2 size={14} style={{ color: 'var(--ok)', flex: 'none', marginTop: 2 }} />
                ) : p.status === 'in_progress' ? (
                  <CircleDot size={14} style={{ color: 'var(--accent)', flex: 'none', marginTop: 2 }} />
                ) : (
                  <Circle size={14} className="muted" style={{ flex: 'none', marginTop: 2 }} />
                )}
                <span>{p.content}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function Header({ session, cwd }: { session: SessionState | null; cwd: string | null }) {
  const t = useT()
  const conn = useStore((s) => (cwd ? s.conns[s.connByCwd[cwd]] : undefined))
  const ws = useStore((s) => s.prefs?.workspaces.find((w) => w.path === cwd))
  const inspector = useStore((s) => s.inspector)
  const [editing, setEditing] = useState(false)
  const [title, setTitle] = useState('')
  const toggle = (i: typeof inspector) => set({ inspector: inspector === i ? null : i })
  const extras = ws ? extraFolders(ws) : []

  const status =
    conn?.status === 'ready' ? (
      <span className="pill ok" title={conn.init?.agentInfo ? `${conn.init.agentInfo.name} ${conn.init.agentInfo.version}` : undefined}>
        <span className="dot" />
        {t('connected')}
      </span>
    ) : conn?.status === 'connecting' ? (
      <span className="pill">
        <Spinner size={10} /> {t('connecting')}
      </span>
    ) : conn ? (
      <span className="pill err">
        <span className="dot" />
        {t(conn.status)}
      </span>
    ) : null

  return (
    <div className="header drag">
      <div className="grow" style={{ minWidth: 0 }}>
        {session && editing ? (
          <input
            className="input nodrag"
            style={{ maxWidth: 420, height: 28 }}
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => setEditing(false)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                renameSession(session.id, title.trim())
                setEditing(false)
              }
              if (e.key === 'Escape') setEditing(false)
            }}
          />
        ) : (
          <div
            className="header-title nodrag"
            style={{ display: 'inline-block', maxWidth: '100%' }}
            onDoubleClick={() => {
              if (!session) return
              setTitle(session.title || '')
              setEditing(true)
            }}
            title={session ? t('Double-click to rename') : undefined}
          >
            {session ? session.title || t('New chat') : cwd ? ws?.name || basename(cwd) : 'Super Claude'}
          </div>
        )}
        {cwd && (
          <div className="header-sub project-path">
            <span className="ellipsis">{cwd}</span>
            {extras.length > 0 && (
              <span className="pill nodrag" title={extras.join('\n')}>
                +{extras.length}
              </span>
            )}
            {ws?.trust === 'untrusted' && <span style={{ color: 'var(--warn)' }}>· {t('untrusted')}</span>}
          </div>
        )}
      </div>
      {status}
      {cwd && <UsageMeter cwd={cwd} />}
      {session && (
        <>
          <button className={`icon-btn ${inspector === 'context' ? 'active' : ''}`} title={t('Context')} onClick={() => toggle('context')}>
            <Layers size={16} />
          </button>
          <button className={`icon-btn ${inspector === 'mcp' ? 'active' : ''}`} title={t('MCP servers')} onClick={() => toggle('mcp')}>
            <Plug size={16} />
          </button>
          <button className={`icon-btn ${inspector === 'tools' ? 'active' : ''}`} title={t('Tools')} onClick={() => toggle('tools')}>
            <Wrench size={16} />
          </button>
        </>
      )}
      {cwd && (
        <Dropdown
          align="right"
          width={240}
          entries={() => [
            ...(session
              ? [
                  { key: 'fork', label: t('Fork session'), icon: <GitBranch size={14} />, onSelect: () => forkSession(session.id) },
                  {
                    key: 'export',
                    label: t('Export transcript…'),
                    icon: <Download size={14} />,
                    onSelect: () => api.dialog.saveText(`${(session.title || 'kiro-session').replace(/[^\w.-]+/g, '-')}.md`, transcript(session))
                  },
                  {
                    key: 'id',
                    label: t('Copy session ID'),
                    icon: <Copy size={14} />,
                    onSelect: () => navigator.clipboard.writeText(session.id).then(() => toast(t('Copied')))
                  },
                  { key: 'hooks', label: t('Hooks'), icon: <Sparkles size={14} />, onSelect: () => set({ inspector: 'hooks' }) },
                  { key: 'console', label: t('Extension console'), icon: <Cable size={14} />, onSelect: () => set({ inspector: 'console' }) },
                  { key: 'log', label: t('Protocol log'), icon: <ScrollText size={14} />, onSelect: () => set({ inspector: 'log' }) }
                ]
              : []),
            { key: 'stderr', label: t('Agent output (stderr)'), icon: <ScrollText size={14} />, onSelect: () => set({ inspector: 'stderr' }) },
            { key: 'reconnect', label: t('Restart agent'), icon: <RefreshCw size={14} />, onSelect: () => reconnect(cwd) },
            { key: 'tui', label: t('Open Kiro TUI here'), icon: <SquareTerminal size={14} />, onSelect: () => openTerminal([], cwd, 'kiro-cli') },
            { key: 'reveal', label: t('Reveal workspace'), icon: <FolderOpen size={14} />, onSelect: () => api.shell.reveal(cwd) },
            ...(session
              ? [{ key: 'delete', label: t('Delete session'), danger: true, icon: <Trash2 size={14} />, onSelect: () => confirm(t('Delete this session permanently?')) && deleteSession(cwd, session.id) }]
              : [])
          ]}
          trigger={(_o, toggle) => (
            <button className="icon-btn" onClick={toggle} title={t('More')}>
              <MoreHorizontal size={16} />
            </button>
          )}
        />
      )}
    </div>
  )
}

function AuthScreen({ connId, cwd }: { connId: string; cwd: string }) {
  const t = useT()
  const conn = useStore((s) => s.conns[connId])
  const methods: any[] = conn?.init?.authMethods || []
  return (
    <div className="empty">
      <div className="logo">
        <LogIn size={24} />
      </div>
      <h1>{t('Sign in to Kiro')}</h1>
      <p className="muted" style={{ maxWidth: 460, margin: 0 }}>
        {t('kiro-cli needs a signed-in Kiro account. Sign in, then reconnect.')}
      </p>
      <div className="row wrap" style={{ justifyContent: 'center' }}>
        {methods.map((m) => (
          <button key={m.id} className="btn accent" onClick={() => authenticate(connId, m)}>
            {m.name || m.id}
          </button>
        ))}
        {!methods.some((m) => m.type === 'terminal') && (
          <button className="btn accent" onClick={() => openTerminal(['login'], cwd, 'kiro-cli login')}>
            {t('Sign in with kiro-cli login')}
          </button>
        )}
        <button className="btn" onClick={() => newChat(cwd)}>
          <RefreshCw size={14} /> {t('Reconnect')}
        </button>
      </div>
      {conn?.error && <div className="muted small">{conn.error}</div>}
    </div>
  )
}

function Empty({ cwd }: { cwd: string | null }) {
  const t = useT()
  const cliInfo = useStore((s) => s.cli)
  const conn = useStore((s) => (cwd ? s.conns[s.connByCwd[cwd]] : undefined))
  const [starting, setStarting] = useState(false)
  const wsName = useStore((s) => s.prefs?.workspaces.find((w) => w.path === cwd)?.name)
  if (cliInfo && !cliInfo.path) {
    return (
      <div className="empty">
        <div className="logo">
          <SquareTerminal size={24} />
        </div>
        <h1>{t('kiro-cli not found')}</h1>
        <p className="muted" style={{ maxWidth: 520, margin: 0 }}>
          {t('Install Kiro CLI 3.x, or point Super Claude at an existing kiro-cli binary.')}
        </p>
        <div className="row">
          <button className="btn" onClick={() => api.shell.openExternal('https://kiro.dev/docs/cli/')}>
            {t('Installation guide')}
          </button>
          <button className="btn accent" onClick={() => set({ view: 'settings', settingsTab: 'general' })}>
            {t('Set kiro-cli path')}
          </button>
        </div>
      </div>
    )
  }
  if (conn?.status === 'auth') return <AuthScreen connId={conn.id} cwd={cwd!} />
  const start = async (text?: string) => {
    if (!cwd) return pickWorkspace()
    setStarting(true)
    try {
      if (text?.startsWith('/')) {
        const id = await newChat(cwd)
        if (id) window.dispatchEvent(new CustomEvent('kiro:insert', { detail: text }))
      } else await newChat(cwd, text ? [{ type: 'text', text }] : undefined)
    } finally {
      setStarting(false)
    }
  }
  return (
    <div className="empty">
      <div className="logo">
        <Sparkles size={24} />
      </div>
      <h1>{cwd ? t('What should we build in {name}?', { name: wsName || basename(cwd) }) : t("Let's build")}</h1>
      {conn?.status === 'error' || conn?.status === 'closed' ? (
        <div className="notice error" style={{ maxWidth: 640 }}>
          <div className="grow">
            <div>{conn.error || t('The agent process stopped.')}</div>
            {conn.stderr && <pre>{conn.stderr.slice(-2000)}</pre>}
          </div>
        </div>
      ) : null}
      <div className="row">
        {cwd ? (
          <button className="btn accent" disabled={starting} onClick={() => start()}>
            {starting ? <Spinner /> : <Sparkles size={14} />} {t('New chat')}
          </button>
        ) : null}
        <button className="btn" onClick={pickWorkspace}>
          <FolderOpen size={14} /> {cwd ? t('Other folder…') : t('Open a folder…')}
        </button>
      </div>
      {cwd && (
        <div className="starters">
          {STARTERS.map((s) => (
            <button key={s.title} className="starter" onClick={() => start(s.text.startsWith('/') ? s.text : t(s.text))} disabled={starting}>
              <b>{t(s.title)}</b>
              {s.text.startsWith('/') ? t('Switch to the planning agent') : t(s.text)}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function ChatView() {
  const t = useT()
  const session = useStore((s) => (s.activeSessionId ? s.sessions[s.activeSessionId] : null))
  const cwd = useStore((s) => s.activeCwd)
  const conn = useStore((s) => (session ? s.conns[session.connId] : undefined))

  // Number keys answer the first pending approval when no input has focus.
  useEffect(() => {
    if (!session) return
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
      const n = parseInt(e.key)
      if (!n) return
      const p = pendingPermissions(session)[0]
      const opt = p?.options[n - 1]
      if (opt && (opt.kind === 'allow_once' || opt.kind === 'reject_once')) respondPermission(p, opt.optionId)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [session])

  return (
    <div className="chat">
      <Header session={session} cwd={session?.cwd || cwd} />
      {session ? (
        <>
          {conn?.status === 'auth' ? (
            <AuthScreen connId={conn.id} cwd={session.cwd} />
          ) : (
            <>
              <Transcript session={session} />
              {(conn?.status === 'closed' || conn?.status === 'error') && (
                <div style={{ padding: '0 24px 8px' }}>
                  <div className="column notice error">
                    <div className="grow">{t('The agent process stopped. Restart it to continue this session.')}</div>
                    <button className="btn sm" onClick={() => reconnect(session.cwd)}>
                      <RefreshCw size={12} /> {t('Restart')}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
          <PlanPanel session={session} />
          <Composer session={session} />
        </>
      ) : (
        <Empty cwd={cwd} />
      )}
    </div>
  )
}

export const HELP_SHORTCUTS: [string, string][] = [
  ['↵ / ⇧↵', tk('Send / newline')],
  ['⇧⇥', tk('Toggle plan agent')],
  ['Esc', tk('Stop the running turn')],
  ['↑ / ↓', tk('Prompt history')],
  ['/', tk('Commands')],
  ['@', tk('Mention a file')],
  ['1–9', tk('Answer the pending approval')],
  ['⌘N', tk('New chat')],
  ['⌘O', tk('Open folder')],
  ['⌘K', tk('Command palette')],
  ['⌘B', tk('Toggle sidebar')],
  ['⌘,', tk('Settings')]
]

