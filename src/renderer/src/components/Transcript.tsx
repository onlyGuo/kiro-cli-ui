import { AlertTriangle, Brain, Check, ChevronRight, Copy, GitBranch, Info, Layers, Users, XCircle } from 'lucide-react'
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { fmtMs } from '../lib/api'
import { forkSession, sessionCap } from '../lib/client'
import { describeBlock, findKey } from '../lib/session'
import { useStore } from '../lib/store'
import type { Item, SessionState } from '../lib/types'
import { Markdown } from './Markdown'
import { PermissionPrompt, ToolCard } from './ToolCard'
import { Spinner } from './ui'
import { useT, type TFn } from '../lib/i18n'

function CopyBtn({ text }: { text: string }) {
  const t = useT()
  const [done, setDone] = useState(false)
  return (
    <button
      className="icon-btn sm"
      title={t('Copy')}
      onClick={() => {
        navigator.clipboard.writeText(text)
        setDone(true)
        setTimeout(() => setDone(false), 1200)
      }}
    >
      {done ? <Check size={13} /> : <Copy size={13} />}
    </button>
  )
}

function UserMsg({ item, session }: { item: Extract<Item, { kind: 'user' }>; session: SessionState }) {
  const t = useT()
  const cursor = item.messageId ? session.cursors[item.messageId] : undefined
  const canFork = sessionCap(session.connId, 'fork')
  const text = item.blocks.map(describeBlock).join('\n')
  return (
    <div className="msg-user">
      <div className="bubble">
        {item.blocks.map((b: any, i) => {
          if (b.type === 'text') return <span key={i}>{b.text}</span>
          if (b.type === 'image') return <img key={i} src={`data:${b.mimeType};base64,${b.data}`} />
          if (b.type === 'resource_link' || b.type === 'resource')
            return (
              <span key={i} className="pill accent" style={{ margin: '2px 4px 2px 0' }}>
                @{b.name || b.resource?.uri?.split('/').pop()}
              </span>
            )
          return <span key={i}>[{b.type}]</span>
        })}
      </div>
      <div className="msg-actions">
        <CopyBtn text={text} />
        {canFork && (
          <button className="icon-btn sm" title={cursor ? t('Fork from this message') : t('Fork session')} onClick={() => forkSession(session.id, cursor)}>
            <GitBranch size={13} />
          </button>
        )}
      </div>
    </div>
  )
}

const Thought = memo(function Thought({ text, live }: { text: string; live: boolean }) {
  const t = useT()
  const show = useStore((s) => s.prefs?.showThoughts ?? true)
  if (!show) return null
  return (
    <details className="thought" open={live}>
      <summary>
        <Brain size={13} />
        <span className={live ? 'shimmer' : ''}>{live ? t('Thinking') : t('Thought')}</span>
        <ChevronRight size={12} />
      </summary>
      <div className="thought-body">{text}</div>
    </details>
  )
})

type TurnItem = Extract<Item, { kind: 'turn' }>

function turnParts(item: TurnItem | undefined, t: TFn): string[] {
  if (!item) return []
  const credits = findKey(item.summary, 'credits') ?? findKey(item.summary, 'creditsUsed') ?? findKey(item.summary, 'totalCredits')
  const parts = [fmtMs(item.elapsedMs)]
  if (typeof credits === 'number') parts.push(t('{n} credits', { n: credits.toFixed(credits < 1 ? 3 : 2) }))
  if (item.stopReason && item.stopReason !== 'end_turn') parts.push(t(item.stopReason.replace(/_/g, ' ')))
  return parts.filter(Boolean)
}

function TurnFooter({ item }: { item: TurnItem }) {
  const t = useT()
  return <div className="turn-end">{turnParts(item, t).join(' · ')}</div>
}

function NoticeView({ item }: { item: Extract<Item, { kind: 'notice' }> }) {
  const t = useT()
  const Icon = item.level === 'error' ? XCircle : item.level === 'warning' ? AlertTriangle : Info
  return (
    <div className={`notice ${item.level}`}>
      <Icon size={14} style={{ flex: 'none', marginTop: 2 }} />
      <div className="grow">
        <div>{t(item.text)}</div>
        {item.detail && <pre>{item.detail}</pre>}
      </div>
    </div>
  )
}

function ItemView({ item, session, last }: { item: Item; session: SessionState; last: boolean }) {
  const t = useT()
  switch (item.kind) {
    case 'user':
      return <UserMsg item={item} session={session} />
    case 'agent':
      return (
        <div className="msg-agent">
          {item.text && <Markdown text={item.text} />}
          {item.extra?.map((b: any, i) =>
            b.type === 'image' ? (
              <img key={i} src={`data:${b.mimeType};base64,${b.data}`} style={{ maxWidth: '100%', borderRadius: 8 }} />
            ) : (
              <div key={i} className="pill">{describeBlock(b)}</div>
            )
          )}
          {!(last && session.running) && item.text && (
            <div className="msg-actions">
              <CopyBtn text={item.text} />
            </div>
          )}
        </div>
      )
    case 'thought':
      return <Thought text={item.text} live={last && session.running} />
    case 'tool':
      return <ToolCard tool={item.tool} cwd={session.cwd} />
    case 'permission':
      return item.perm.resolved ? (
        <div className="notice">{t('Permission: {result}', { result: t(item.perm.resolved) })}</div>
      ) : (
        <PermissionPrompt perm={item.perm} standalone />
      )
    case 'notice':
      return <NoticeView item={item} />
    case 'turn':
      return <TurnFooter item={item} />
    case 'compaction':
      return (
        <details className="thought">
          <summary>
            <Layers size={13} />
            {item.status === 'in_progress' ? (
              <span className="shimmer">{t('Compacting context')}</span>
            ) : item.status === 'failed' ? (
              <span style={{ color: 'var(--err)' }}>{t('Compaction failed')} {item.error ? `: ${item.error}` : ''}</span>
            ) : (
              <span>{t('Context compacted')}</span>
            )}
          </summary>
          {item.summary && <div className="thought-body">{item.summary}</div>}
        </details>
      )
    case 'subagent':
      return (
        <div className="notice">
          <Users size={14} style={{ flex: 'none', marginTop: 2 }} />
          <div className="grow">
            {t('Subagent')} <b>{item.title || item.sessionId}</b>
          </div>
          <span className={`pill ${item.state === 'running' ? 'accent' : ''}`}>
            {item.state === 'running' && <Spinner size={10} />}
            {t(item.state || 'started')}
          </span>
        </div>
      )
    case 'message':
      return (
        <div className="msg-agent" style={{ borderLeft: '2px solid var(--border)', paddingLeft: 12 }}>
          <div className="small muted">{item.from ? t('Message from {who}', { who: item.from }) : t('Message')}</div>
          <Markdown text={item.text} />
        </div>
      )
    case 'plan_doc':
      return (
        <div className="card" style={{ padding: 14, margin: '8px 0' }}>
          <div className="small muted" style={{ marginBottom: 6 }}>
            {t('Plan')} {item.path ? `· ${item.path}` : ''}
          </div>
          <Markdown text={item.content} />
        </div>
      )
  }
}

function Working({ session }: { session: SessionState }) {
  const t = useT()
  const [, tick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 1000)
    return () => clearInterval(t)
  }, [])
  const last = session.items[session.items.length - 1]
  const waiting = session.items.some(
    (i) => (i.kind === 'tool' && i.tool.permission && !i.tool.permission.resolved) || (i.kind === 'permission' && !i.perm.resolved)
  )
  if (last?.kind === 'thought' || last?.kind === 'agent') return null
  return (
    <div className="row small muted" style={{ margin: '10px 0' }}>
      {waiting ? null : <Spinner size={12} />}
      <span className={waiting ? '' : 'shimmer'}>{waiting ? t('Waiting for your approval') : t('Working')}</span>
      <span>{fmtMs(Date.now() - (session.turnStartedAt || Date.now()))}</span>
    </div>
  )
}

// Intermediate work of a turn. Errors, warnings and plan documents stay visible.
const PROCESS_KINDS = new Set(['thought', 'tool', 'permission', 'subagent', 'compaction', 'message'])
const isProcess = (it: Item) => PROCESS_KINDS.has(it.kind) || (it.kind === 'notice' && it.level === 'info')
const isPending = (it: Item) =>
  (it.kind === 'tool' && !!it.tool.permission && !it.tool.permission.resolved) || (it.kind === 'permission' && !it.perm.resolved)

interface TurnGroup {
  key: string
  user?: Extract<Item, { kind: 'user' }>
  body: Item[]
  end?: TurnItem
}

export function groupTurns(items: Item[]): TurnGroup[] {
  const out: TurnGroup[] = []
  let cur: TurnGroup = { key: 'start', body: [] }
  for (const it of items) {
    if (it.kind === 'user') {
      if (cur.user || cur.body.length || cur.end) out.push(cur)
      cur = { key: it.id, user: it, body: [] }
    } else if (it.kind === 'turn') cur.end = it
    else cur.body.push(it)
  }
  if (cur.user || cur.body.length || cur.end) out.push(cur)
  return out
}

function TurnView({ group, session, live }: { group: TurnGroup; session: SessionState; live: boolean }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const body = group.body
  const user = group.user ? <UserMsg item={group.user} session={session} /> : null

  // While the turn runs, show every step as it happens.
  if (live) {
    return (
      <>
        {user}
        <div className="process live">
          {body.map((it, i) => (
            <ItemView key={it.id} item={it} session={session} last={i === body.length - 1} />
          ))}
        </div>
      </>
    )
  }

  let lastStep = -1
  body.forEach((it, i) => {
    if (isProcess(it)) lastStep = i
  })
  const head = body.slice(0, lastStep + 1)
  const steps = head.filter((it) => isProcess(it) || it.kind === 'agent')
  const kept = head.filter((it) => !isProcess(it) && it.kind !== 'agent')
  const result = body.slice(lastStep + 1)

  if (lastStep < 0) {
    return (
      <>
        {user}
        {body.map((it) => (
          <ItemView key={it.id} item={it} session={session} last={false} />
        ))}
        {group.end && <TurnFooter item={group.end} />}
      </>
    )
  }

  const tools = steps.filter((it) => it.kind === 'tool') as Extract<Item, { kind: 'tool' }>[]
  const failed = tools.filter((it) => it.tool.status === 'failed').length
  const expanded = open || steps.some(isPending)
  const label = [
    tools.length ? t('{n} steps', { n: tools.length }) : t('Thought process'),
    ...(failed ? [t('{n} failed', { n: failed })] : []),
    ...turnParts(group.end, t)
  ].join(' · ')

  return (
    <>
      {user}
      <button className={`steps-toggle ${expanded ? 'open' : ''}`} onClick={() => setOpen(!expanded)}>
        <ChevronRight size={13} className="chev" />
        <span>{label}</span>
      </button>
      {expanded && (
        <div className="process">
          {steps.map((it) => (
            <ItemView key={it.id} item={it} session={session} last={false} />
          ))}
        </div>
      )}
      {[...kept, ...result].map((it) => (
        <ItemView key={it.id} item={it} session={session} last={false} />
      ))}
    </>
  )
}

export function Transcript({ session }: { session: SessionState }) {
  const t = useT()
  const ref = useRef<HTMLDivElement>(null)
  const stick = useRef(true)

  useLayoutEffect(() => {
    const el = ref.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  })

  useEffect(() => {
    stick.current = true
  }, [session.id])

  return (
    <div
      className="transcript"
      ref={ref}
      onScroll={(e) => {
        const el = e.currentTarget
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
      }}
    >
      <div className="column">
        {session.loading && (
          <div className="row muted small" style={{ justifyContent: 'center', margin: 12 }}>
            <Spinner size={12} /> {t('Loading session…')}
          </div>
        )}
        {groupTurns(session.items).map((g, i, all) => (
          <TurnView key={g.key} group={g} session={session} live={session.running && i === all.length - 1} />
        ))}
        {session.running && <Working session={session} />}
      </div>
    </div>
  )
}
