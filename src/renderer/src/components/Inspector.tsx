import { GitBranch, Play, RefreshCw, RotateCcw, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { fmtMs } from '../lib/api'
import { ext, forkSession, hasExt, refreshUsage, rewindSession, sessionCap } from '../lib/client'
import { LOCAL_COMMANDS, paletteEntries } from '../lib/commands'
import { describeBlock, findKey } from '../lib/session'
import { set, toast, useStore, type ConnInfo, type Inspector as InspectorKind } from '../lib/store'
import type { SessionState } from '../lib/types'
import { fmtCredits } from '../lib/usage'
import { HELP_SHORTCUTS } from '../views/ChatView'
import { Smart } from './Smart'
import { ContextRing, JsonView, Spinner } from './ui'
import { tk, useT } from '../lib/i18n'

const TITLES: Record<string, string> = {
  context: tk('Context'),
  mcp: tk('MCP servers'),
  tools: tk('Tools'),
  usage: tk('Usage'),
  hooks: tk('Hooks'),
  console: tk('Extension console'),
  log: tk('Protocol log'),
  stderr: tk('Agent output'),
  help: tk('Commands & shortcuts'),
  rewind: tk('Rewind')
}

/** Calls an advertised extension method and renders its result. */
function ExtResult({ conn, session, method, params }: { conn: ConnInfo; session: SessionState | null; method: string; params?: any }) {
  const t = useT()
  const [state, setState] = useState<{ loading: boolean; data?: any; error?: string }>({ loading: true })
  const load = () => {
    setState({ loading: true })
    ext(conn.id, method, params ?? (session ? { sessionId: session.id } : {}))
      .then((data) => setState({ loading: false, data }))
      .catch((e) => setState({ loading: false, error: e.message }))
  }
  useEffect(() => {
    if (hasExt(conn.id, method)) load()
  }, [conn.id, method, session?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!hasExt(conn.id, method)) return <div className="muted small">{t('This kiro-cli does not advertise {method}.', { method })}</div>
  return (
    <div className="col">
      <div className="row">
        <span className="mono small muted grow">{method}</span>
        <button className="icon-btn sm" onClick={load} title={t('Refresh')}>
          <RefreshCw size={13} />
        </button>
      </div>
      {state.loading ? <Spinner /> : state.error ? <div className="notice error">{state.error}</div> : <Smart v={state.data} />}
    </div>
  )
}

function ContextPanel({ conn, session }: { conn: ConnInfo; session: SessionState }) {
  const t = useT()
  const pct = session.contextPct
  return (
    <div className="col" style={{ gap: 14 }}>
      {pct != null && (
        <div className="row">
          <ContextRing pct={pct} size={44} />
          <div>
            <div style={{ fontSize: 20, fontWeight: 600 }}>{pct.toFixed(1)}%</div>
            <div className="muted small">{t('of the context window used')}</div>
          </div>
        </div>
      )}
      {session.usage && (
        <div className="small muted">
          {session.usage.used.toLocaleString()} / {session.usage.size.toLocaleString()} {t('tokens')}
          {session.usage.cost ? ` · ${session.usage.cost.amount} ${session.usage.cost.currency}` : ''}
        </div>
      )}
      <div className="row">
        {hasExt(conn.id, '_kiro/session/compact') && (
          <button
            className="btn sm"
            onClick={() =>
              ext(conn.id, '_kiro/session/compact', { sessionId: session.id })
                .then(() => toast(t('Compaction started')))
                .catch((e) => toast(e.message, 'error'))
            }
          >
            {t('Compact now')}
          </button>
        )}
        <button className="btn sm" onClick={() => set({ view: 'settings', settingsTab: 'files' })}>
          {t('Edit steering & context')}
        </button>
      </div>
      <ExtResult conn={conn} session={session} method="_kiro/session/context" />
    </div>
  )
}

function serversOf(snapshot: any): any[] {
  if (!snapshot) return []
  if (Array.isArray(snapshot)) return snapshot
  for (const k of ['servers', 'mcpServers', 'statuses']) if (Array.isArray(snapshot[k])) return snapshot[k]
  const found = Object.values(snapshot).find(Array.isArray)
  if (found) return found as any[]
  if (typeof snapshot.servers === 'object') return Object.entries(snapshot.servers).map(([name, v]: any) => ({ name, ...v }))
  return []
}

function McpPanel({ conn, session }: { conn: ConnInfo; session: SessionState }) {
  const t = useT()
  const servers = serversOf(conn.mcp)
  const canReset = hasExt(conn.id, '_kiro/mcp/resetServer')
  const reset = (name: string, startOAuth: boolean) =>
    ext(conn.id, '_kiro/mcp/resetServer', { sessionId: session.id, serverName: name, startOAuth })
      .then(() => toast(startOAuth ? t('Starting sign-in for {name}', { name }) : t('Restarting {name}', { name })))
      .catch((e) => toast(e.message, 'error'))
  return (
    <div className="col" style={{ gap: 12 }}>
      {servers.length === 0 && (
        <div className="muted small">
          {conn.mcp ? t('No MCP servers in this session.') : t('Waiting for the agent to report MCP status…')}
        </div>
      )}
      {servers.map((s: any, i) => {
        const name = s.name || s.serverName || s.id || `server ${i + 1}`
        const status = s.status || s.state || (s.connected ? 'connected' : s.error ? 'failed' : 'unknown')
        const tools = Array.isArray(s.tools) ? s.tools.length : s.toolCount
        const ok = /connect|ready|running/i.test(String(status))
        return (
          <div key={name} className="card" style={{ padding: 10 }}>
            <div className="row">
              <span className="dot" style={{ color: ok ? 'var(--ok)' : /disabled/i.test(status) ? 'var(--fg-3)' : 'var(--err)' }} />
              <b className="grow ellipsis" style={{ fontWeight: 500 }}>
                {name}
              </b>
              <span className="pill">{String(status)}</span>
            </div>
            {tools != null && <div className="small muted" style={{ marginTop: 4 }}>{t('{n} tools', { n: tools })}</div>}
            {(s.error || s.message) && <div className="small" style={{ color: 'var(--err)', marginTop: 4 }}>{s.error || s.message}</div>}
            {canReset && (
              <div className="row" style={{ marginTop: 8 }}>
                {s.failedAuthorization && (
                  <button className="btn sm accent" onClick={() => reset(name, true)}>
                    {t('Authenticate')}
                  </button>
                )}
                <button className="btn sm" onClick={() => reset(name, false)}>
                  {t('Restart')}
                </button>
              </div>
            )}
          </div>
        )
      })}
      <button className="btn sm" style={{ alignSelf: 'flex-start' }} onClick={() => set({ view: 'settings', settingsTab: 'mcp' })}>
        {t('Manage MCP configuration')}
      </button>
      {conn.mcp && (
        <details>
          <summary className="small muted">{t('Raw snapshot')}</summary>
          <JsonView value={conn.mcp} />
        </details>
      )}
    </div>
  )
}

function UsagePanel({ session }: { session: SessionState | null }) {
  const t = useT()
  const { data, loading, error, fetchedAt } = useStore((s) => s.usage)
  const credits = findKey(session?.lastTurn, 'credits')
  useEffect(() => {
    if (!fetchedAt || Date.now() - fetchedAt > 60_000) void refreshUsage()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="row">
        <span className="small muted grow">{fetchedAt ? t('Updated {time}', { time: new Date(fetchedAt).toLocaleTimeString() }) : ''}</span>
        <button className="icon-btn sm" onClick={() => refreshUsage()} title={t('Refresh')} disabled={loading}>
          <RefreshCw size={13} />
        </button>
      </div>
      {error && <div className="notice error">{error}</div>}
      {!data && loading && <Spinner />}
      {data && (
        <>
          <div className="card" style={{ padding: 12 }}>
            <div className="row">
              <b className="grow">{data.planName}</b>
              {data.billingCycleReset && <span className="small muted">{t('Resets on {date}', { date: data.billingCycleReset })}</span>}
            </div>
            {data.overageCapable && (
              <div className="small muted" style={{ marginTop: 4 }}>
                {t('Overages')}: {data.overagesEnabled ? t('On') : t('Off')}
              </div>
            )}
          </div>
          {data.breakdowns.map((b, i) => {
            const pct = b.hasLimit && b.limit > 0 ? Math.min(100, (b.used / b.limit) * 100) : 0
            const level = pct >= 85 ? 'err' : pct >= 65 ? 'warn' : ''
            return (
              <div key={i} className="card" style={{ padding: 12 }}>
                <div className="row">
                  <span className="grow">{b.displayName}</span>
                  {b.hasLimit && <span className="small muted">{Math.round(pct)}%</span>}
                </div>
                {b.hasLimit ? (
                  <>
                    <div className={`usage-track big ${level}`} style={{ marginTop: 8 }}>
                      <span className="usage-fill" style={{ width: `${pct}%` }} />
                    </div>
                    <div className="row small" style={{ marginTop: 6 }}>
                      <span>{t('Used {used} of {limit}', { used: fmtCredits(b.used), limit: fmtCredits(b.limit) })}</span>
                      <span className="grow" />
                      <span style={{ fontWeight: 600 }}>{t('{left} left', { left: fmtCredits(Math.max(0, b.limit - b.used)) })}</span>
                    </div>
                  </>
                ) : (
                  <div className="small muted" style={{ marginTop: 6 }}>
                    {t('Used {used}', { used: fmtCredits(b.used) })}
                  </div>
                )}
                {b.currentOverages > 0 && (
                  <div className="small" style={{ marginTop: 6, color: 'var(--warn)' }}>
                    {t('Overage {n} · {amount} {currency}', { n: fmtCredits(b.currentOverages), amount: b.overageCharges.toFixed(2), currency: b.currency || 'USD' })}
                  </div>
                )}
              </div>
            )
          })}
          {data.bonusCredits.length > 0 && (
            <div className="col" style={{ gap: 8 }}>
              <div className="small muted">{t('Bonus credits')}</div>
              {data.bonusCredits.map((b, i) => (
                <div key={i} className="card" style={{ padding: 10 }}>
                  <div className="row">
                    <span className="grow small">{b.name}</span>
                    <span className="small muted">
                      {fmtCredits(b.used)} / {fmtCredits(b.total)}
                    </span>
                  </div>
                  {b.daysUntilExpiry != null && (
                    <div className="small muted" style={{ marginTop: 4 }}>
                      {t('Expires in {n} days', { n: b.daysUntilExpiry })}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
          {data.addOnCredits.length > 0 && (
            <div className="col" style={{ gap: 8 }}>
              <div className="small muted">{t('Add-on credits')}</div>
              <Smart v={data.addOnCredits} />
            </div>
          )}
        </>
      )}
      {session?.lastTurn && (
        <div className="card" style={{ padding: 10 }}>
          <div className="small muted">{t('Last turn')}</div>
          {typeof credits === 'number' && <div style={{ fontSize: 18, fontWeight: 600 }}>{t('{n} credits', { n: credits })}</div>}
          <Smart v={session.lastTurn} />
        </div>
      )}
    </div>
  )
}

function Console({ conn, session }: { conn: ConnInfo; session: SessionState | null }) {
  const t = useT()
  const methods = conn.extMethods
  const [method, setMethod] = useState(methods[0] || '')
  const [params, setParams] = useState(JSON.stringify(session ? { sessionId: session.id } : {}, null, 2))
  const [out, setOut] = useState<any>(null)
  const [busy, setBusy] = useState(false)
  const run = async () => {
    let p: any
    try {
      p = JSON.parse(params || '{}')
    } catch {
      return toast(t('Params must be valid JSON'), 'error')
    }
    setBusy(true)
    try {
      setOut({ ok: true, result: await ext(conn.id, method, p) })
    } catch (e: any) {
      setOut({ ok: false, error: e.error || e.message })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="col">
      <div className="small muted">{t('Methods this kiro-cli advertises in agentCapabilities._meta.kiro.extensionMethods.')}</div>
      {methods.length === 0 ? (
        <div className="muted small">{t('No extension methods advertised.')}</div>
      ) : (
        <select className="select mono" value={method} onChange={(e) => setMethod(e.target.value)}>
          {methods.map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
      )}
      <textarea className="textarea" rows={6} value={params} onChange={(e) => setParams(e.target.value)} />
      <button className="btn sm accent" disabled={!method || busy} onClick={run} style={{ alignSelf: 'flex-start' }}>
        {busy ? <Spinner size={12} /> : <Play size={12} />} {t('Call')}
      </button>
      {out && (out.ok ? <Smart v={out.result} /> : <div className="notice error">{JSON.stringify(out.error)}</div>)}
      {out?.ok && <JsonView value={out.result} />}
      <details>
        <summary className="small muted">{t('Agent capabilities')}</summary>
        <JsonView value={conn.init} />
      </details>
      <details>
        <summary className="small muted">{t('Recent extension notifications ({n})', { n: conn.events.length })}</summary>
        {conn.events
          .slice()
          .reverse()
          .map((e, i) => (
            <div key={i} style={{ marginTop: 6 }}>
              <div className="mono small">{e.method}</div>
              <JsonView value={e.params} />
            </div>
          ))}
      </details>
    </div>
  )
}

function LogPanel({ conn }: { conn: ConnInfo }) {
  const t = useT()
  const [log, setLog] = useState<{ t: number; dir: 'in' | 'out'; msg: any }[]>([])
  const [filter, setFilter] = useState('')
  const load = () => window.kiro.acp.log(conn.id).then((l) => setLog(l as any))
  useEffect(() => {
    load()
  }, [conn.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const shown = log.filter((l) => !filter || JSON.stringify(l.msg).includes(filter)).slice(-300).reverse()
  return (
    <div className="col">
      <div className="row">
        <input className="input" placeholder={t('Filter')} value={filter} onChange={(e) => setFilter(e.target.value)} />
        <button className="icon-btn" onClick={load}>
          <RefreshCw size={14} />
        </button>
      </div>
      {shown.map((l, i) => (
        <details key={i}>
          <summary className="mono small" style={{ cursor: 'pointer' }}>
            <span style={{ color: l.dir === 'in' ? 'var(--ok)' : 'var(--accent)' }}>{l.dir === 'in' ? '←' : '→'}</span>{' '}
            {l.msg.method || (l.msg.error ? 'error' : 'result')} {l.msg.id != null ? `#${l.msg.id}` : ''}{' '}
            <span className="muted">{new Date(l.t).toLocaleTimeString()}</span>
          </summary>
          <JsonView value={l.msg} />
        </details>
      ))}
    </div>
  )
}

function RewindPanel({ session }: { session: SessionState }) {
  const t = useT()
  const users = session.items.filter((i) => i.kind === 'user') as any[]
  const canFork = sessionCap(session.connId, 'fork')
  const canRewind = sessionCap(session.connId, 'rewind') || hasExt(session.connId, 'session/rewind')
  return (
    <div className="col">
      <div className="small muted">{t('Fork creates a new session from the chosen message. The original session is kept.')}</div>
      {users
        .slice()
        .reverse()
        .map((u, i) => {
          const cursor = u.messageId ? session.cursors[u.messageId] : undefined
          return (
            <div key={u.id} className="card" style={{ padding: 10 }}>
              <div className="small muted">{t('Turn {n}', { n: users.length - i })}</div>
              <div className="ellipsis" style={{ margin: '4px 0 8px' }}>
                {u.blocks.map(describeBlock).join(' ')}
              </div>
              <div className="row">
                {canFork && (
                  <button className="btn sm" disabled={!cursor} onClick={() => forkSession(session.id, cursor)}>
                    <GitBranch size={12} /> {t('Fork here')}
                  </button>
                )}
                {canRewind && cursor && (
                  <button className="btn sm danger" onClick={() => confirm(t('Rewind this session? Later turns are dropped.')) && rewindSession(session.id, cursor)}>
                    <RotateCcw size={12} /> {t('Rewind')}
                  </button>
                )}
              </div>
            </div>
          )
        })}
    </div>
  )
}

function HelpPanel({ session }: { session: SessionState | null }) {
  const t = useT()
  const entries = paletteEntries(session)
  return (
    <div className="col" style={{ gap: 14 }}>
      <table className="table">
        <tbody>
          {HELP_SHORTCUTS.map(([k, d]) => (
            <tr key={k}>
              <td style={{ width: 90 }}>
                <span className="kbd">{k}</span>
              </td>
              <td>{t(d)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <table className="table">
        <tbody>
          {entries.map((c) => (
            <tr key={c.name}>
              <td className="mono" style={{ width: 120 }}>
                /{c.name}
              </td>
              <td>
                {t(c.description)}
                {c.hint && <div className="muted small mono">{c.hint}</div>}
              </td>
              <td>{c.source === 'agent' ? <span className="pill accent">kiro</span> : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="small muted">{t('{n} commands run in Super Claude; the rest are handled by kiro-cli.', { n: LOCAL_COMMANDS.length })}</div>
    </div>
  )
}

export function InspectorDrawer({ kind }: { kind: NonNullable<InspectorKind> }) {
  const t = useT()
  const session = useStore((s) => (s.activeSessionId ? s.sessions[s.activeSessionId] : null))
  const activeCwd = useStore((s) => s.activeCwd)
  const cwd = session?.cwd || activeCwd
  const conn = useStore((s) => (session ? s.conns[session.connId] : cwd ? s.conns[s.connByCwd[cwd]] : undefined))
  let body: React.ReactNode = <div className="muted small">{t('Start a session first.')}</div>
  if (kind === 'help') body = <HelpPanel session={session} />
  else if (kind === 'usage') body = <UsagePanel session={session} />
  else if (kind === 'stderr' && conn) body = <pre className="out" style={{ maxHeight: 'none' }}>{conn.stderr || t('No output.')}</pre>
  else if (conn && kind === 'console') body = <Console conn={conn} session={session} />
  else if (conn && kind === 'log') body = <LogPanel conn={conn} />
  else if (conn && session) {
    if (kind === 'context') body = <ContextPanel conn={conn} session={session} />
    else if (kind === 'mcp') body = <McpPanel conn={conn} session={session} />
    else if (kind === 'tools')
      body = (
        <div className="col">
          {conn.tools ? <Smart v={conn.tools} /> : <div className="muted small">{t('Waiting for the agent to report its tools…')}</div>}
          <button className="btn sm" style={{ alignSelf: 'flex-start' }} onClick={() => set({ view: 'settings', settingsTab: 'permissions' })}>
            {t('Edit permission rules')}
          </button>
        </div>
      )
    else if (kind === 'hooks') body = <ExtResult conn={conn} session={session} method="_kiro/hooks/list" />
    else if (kind === 'rewind') body = <RewindPanel session={session} />
  }
  return (
    <aside className="inspector">
      <div className="inspector-head">
        <span className="grow">{t(TITLES[kind])}</span>
        {session?.turnStartedAt && session.running && <span className="small muted">{fmtMs(Date.now() - session.turnStartedAt)}</span>}
        <button className="icon-btn sm" onClick={() => set({ inspector: null })}>
          <X size={14} />
        </button>
      </div>
      <div className="inspector-body">{body}</div>
    </aside>
  )
}
