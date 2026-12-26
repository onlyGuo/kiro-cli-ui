import { AlertTriangle, Brain, Check, ChevronRight, Copy, GitBranch, Info, Layers, Users, XCircle } from 'lucide-react'
import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { fmtMs } from '../lib/api'
import { forkSession, sessionCap } from '../lib/client'
import { attachedPath, describeBlock, findKey, stripSteerNotes } from '../lib/session'
import { useStore } from '../lib/store'
import type { ContentBlock, Item, SessionState } from '../lib/types'
import { Markdown } from './Markdown'
import { PermissionPrompt, ToolCard } from './ToolCard'
import { Spinner } from './ui'
import { useFirstSeen, useSmoothText } from '../lib/smooth'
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

const filePill = (name: string, key: string | number, title?: string) => (
  <span key={key} className="pill accent" style={{ margin: '2px 4px 2px 0' }} title={title}>
    @{name}
  </span>
)

/**
 * A user text block. Attachment lines show as file pills, unless a resource
 * block for the same file already shows one.
 */
function UserText({ text, blocks }: { text: string; blocks: ContentBlock[] }) {
  const lines = text.split('\n')
  if (!lines.some((l) => attachedPath(l))) return <span>{text}</span>
  const linked = new Set(blocks.map((b: any) => (b.type === 'resource_link' ? b.uri : b.type === 'resource' ? b.resource?.uri : null)).filter(Boolean))
  const plain = lines.filter((l) => !attachedPath(l)).join('\n').trimEnd()
  const pills = lines
    .map(attachedPath)
    .filter((p): p is string => !!p && !linked.has('file://' + p))
    .map((p) => filePill(p.split('/').pop() || p, p, p))
  return (
    <>
      {plain && <span>{plain}</span>}
      {pills.length > 0 && <div>{pills}</div>}
    </>
  )
}

function UserMsg({ item, session }: { item: Extract<Item, { kind: 'user' }>; session: SessionState }) {
  const t = useT()
  const cursor = item.messageId ? session.cursors[item.messageId] : undefined
  const canFork = sessionCap(session.connId, 'fork')
  const text = item.blocks.map(describeBlock).join('\n')
  const steer = item.steer
  return (
    <div className={`msg-user ${steer ? `steer steer-${steer.state}` : ''}`}>
      {steer && (
        <div className="steer-label">
          {steer.state === 'delivered' ? t('Sent to the agent') : steer.state === 'dropped' ? t('Not delivered: the turn was stopped') : t('Waiting for the agent’s next step')}
        </div>
      )}
      <div className="bubble">
        {item.blocks.map((b: any, i) => {
          if (b.type === 'text') return <UserText key={i} text={b.text} blocks={item.blocks} />
          if (b.type === 'image') return <img key={i} src={`data:${b.mimeType};base64,${b.data}`} />
          if (b.type === 'resource_link' || b.type === 'resource') return filePill(b.name || b.resource?.uri?.split('/').pop(), i, (b.uri || b.resource?.uri)?.replace(/^file:\/\//, ''))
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

const Thought = memo(function Thought({ id, text: full, live }: { id: string; text: string; live: boolean }) {
  const t = useT()
  const show = useStore((s) => s.prefs?.showThoughts ?? true)
  const { text } = useSmoothText(id, full, live)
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

function AgentMsg({ item, session, last }: { item: Extract<Item, { kind: 'agent' }>; session: SessionState; last: boolean }) {
  const live = last && session.running
  const { text, active } = useSmoothText(item.id, stripSteerNotes(item.text), live)
  return (
    <div className="msg-agent">
      {text && <Markdown text={text} streaming={active} />}
      {item.extra?.map((b: any, i) =>
        b.type === 'image' ? (
          <img key={i} className="fade-img" src={`data:${b.mimeType};base64,${b.data}`} style={{ maxWidth: '100%', borderRadius: 8 }} />
        ) : (
          <div key={i} className="pill">{describeBlock(b)}</div>
        )
      )}
      {!active && item.text && (
        <div className="msg-actions">
          <CopyBtn text={stripSteerNotes(item.text)} />
        </div>
      )}
    </div>
  )
}

/** Gives items that appear for the first time an entrance animation. */
function Enter({ id, children }: { id: string; children: ReactNode }) {
  const fresh = useFirstSeen(id)
  return fresh ? <div className="enter">{children}</div> : <>{children}</>
}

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
      return <AgentMsg item={item} session={session} last={last} />
    case 'thought':
      return <Thought id={item.id} text={item.text} live={last && session.running} />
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
    // A message sent mid-turn belongs to that turn.
    if (it.kind === 'user' && !it.steer) {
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
  const user = group.user ? (
    <Enter id={group.user.id}>
      <UserMsg item={group.user} session={session} />
    </Enter>
  ) : null

  // While the turn runs, show every step as it happens.
  if (live) {
    return (
      <>
        {user}
        <div className="process live">
          {body.map((it, i) => (
            <Enter key={it.id} id={it.id}>
              <ItemView item={it} session={session} last={i === body.length - 1} />
            </Enter>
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
        {group.end && (
          <Enter id={group.end.id}>
            <TurnFooter item={group.end} />
          </Enter>
        )}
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
        <div className="process enter-soft">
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

/** Turns rendered at first; scrolling up adds this many more each time. */
const PAGE = 10

export function Transcript({ session }: { session: SessionState }) {
  const t = useT()
  const ref = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const [limit, setLimit] = useState(PAGE)
  // Distance from the bottom to keep while earlier turns are added above.
  const anchor = useRef<number | null>(null)

  const groups = groupTurns(session.items)
  const hidden = Math.max(0, groups.length - limit)
  const more = () => {
    const el = ref.current
    if (!el || anchor.current !== null) return
    anchor.current = el.scrollHeight - el.scrollTop
    setLimit((l) => l + PAGE)
  }

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    if (anchor.current !== null) {
      el.scrollTop = el.scrollHeight - anchor.current
      anchor.current = null
    } else if (stick.current) el.scrollTop = el.scrollHeight
    // Too little to scroll: there is no scrolling up to ask for more.
    if (hidden && el.scrollHeight <= el.clientHeight + 200) more()
  })

  // Text reveals inside each message without re-rendering the transcript,
  // so follow the content's size instead of renders.
  useEffect(() => {
    const el = ref.current
    const col = el?.firstElementChild
    if (!el || !col) return
    const ro = new ResizeObserver(() => {
      if (stick.current && anchor.current === null) el.scrollTop = el.scrollHeight
    })
    ro.observe(col)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    stick.current = true
    setLimit(PAGE)
  }, [session.id])

  return (
    <div
      className="transcript"
      ref={ref}
      onScroll={(e) => {
        const el = e.currentTarget
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
        if (hidden && el.scrollTop < 400) more()
      }}
    >
      <div className="column">
        {session.loading && (
          <div className="row muted small" style={{ justifyContent: 'center', margin: 12 }}>
            <Spinner size={12} /> {t('Loading session…')}
          </div>
        )}
        {hidden > 0 && (
          <button className="btn sm ghost" style={{ alignSelf: 'center', margin: '4px auto 12px', display: 'flex' }} onClick={more}>
            {t('Show earlier messages')}
          </button>
        )}
        {groups.slice(hidden).map((g, i, shown) => (
          <TurnView key={g.key} group={g} session={session} live={session.running && i === shown.length - 1} />
        ))}
        {session.running && <Working session={session} />}
      </div>
    </div>
  )
}
