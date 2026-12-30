import { AlertTriangle, ArrowUp, ArrowRightLeft, CheckCircle2, CircleHelp, FileText, FolderInput, History, Info, Square, XCircle } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { ChatEntry, Employee } from '../../../shared/employee'
import { engineText, loadChat, sendToEmployee, stopReply, watchLine, type SystemEntry } from '../lib/employees'
import { useT } from '../lib/i18n'
import { useSmoothText } from '../lib/smooth'
import { useStore } from '../lib/store'
import { Markdown } from './Markdown'
import { TaskCardView } from './TaskCardView'
import { Spinner } from './ui'

function Reply({ entry }: { entry: Extract<ChatEntry, { role: 'employee' }> }) {
  const { text, active } = useSmoothText(entry.id, entry.text, !!entry.streaming)
  return (
    <div className="msg-agent">
      <Markdown text={text} streaming={active} />
    </div>
  )
}

/** A one-line note about what happened. */
function Line({ icon, tone = '', title, children }: { icon: ReactNode; tone?: string; title?: string; children: ReactNode }) {
  return (
    <div className={`emp-line ${tone}`} title={title}>
      {icon}
      <span>{children}</span>
    </div>
  )
}

/** Something from the worker the user should read. */
function Note({ icon, label, tone, text }: { icon: ReactNode; label: string; tone: string; text: string }) {
  return (
    <div className={`emp-note ${tone}`}>
      <div className="emp-note-head">
        {icon} {label}
      </div>
      <Markdown text={text} />
    </div>
  )
}

function System({ entry }: { entry: SystemEntry }) {
  const t = useT()
  const text = engineText(entry.text ?? '', t)
  switch (entry.code) {
    case 'inherited':
      return (
        <Line icon={<History size={12} />} title={entry.text}>
          {t('Inherited the session: {title}', { title: entry.text || t('Untitled session') })}
        </Line>
      )
    case 'relayed':
      return (
        <Line icon={<ArrowRightLeft size={12} />} title={text}>
          {t('Passed on to the task: {text}', { text })}
        </Line>
      )
    case 'delivered':
      return (
        <Line icon={<CheckCircle2 size={12} />} title={text}>
          {t('The task received: {text}', { text })}
        </Line>
      )
    case 'proposal':
      return <Line icon={<FileText size={12} />}>{t('Task card ready: {text}', { text })}</Line>
    case 'started':
      return <Line icon={<CheckCircle2 size={12} />}>{t('Confirmed and started: {text}', { text })}</Line>
    case 'paused':
      return <Line icon={<Info size={12} />}>{t('Paused')}</Line>
    case 'resumed':
      return <Line icon={<Info size={12} />}>{t('Resumed')}</Line>
    case 'stopped':
      return <Line icon={<Info size={12} />}>{t('Stopped')}</Line>
    case 'interrupted':
      return (
        <Line icon={<Info size={12} />}>{entry.text === 'untrusted' ? t('Reply stopped: the workspace is untrusted.') : t('Reply stopped')}</Line>
      )
    case 'finished':
      return <Note icon={<CheckCircle2 size={14} />} label={t('Task finished')} tone="ok" text={text} />
    case 'question':
      return <Note icon={<CircleHelp size={14} />} label={t('A question for you')} tone="warn" text={text} />
    case 'report':
      return <Note icon={<FileText size={14} />} label={t('Report')} tone="" text={text} />
    case 'limit':
      return (
        <Line icon={<AlertTriangle size={12} />} tone="warn">
          {text}
        </Line>
      )
    case 'signin':
      return (
        <Line icon={<AlertTriangle size={12} />} tone="warn full">
          {t('Sign-in needed: {what}. Sign in from the MCP servers panel of a chat in this workspace; the next round uses it.', { what: entry.text ?? '' })}
        </Line>
      )
    case 'watch':
      return (
        <Line icon={<AlertTriangle size={12} />} tone="warn full">
          {watchLine(entry.text ?? '', t)}
        </Line>
      )
    case 'moved':
      return (
        <Line icon={<FolderInput size={12} />} tone="full">
          {t('Project folder changed to {path}', { path: entry.text ?? '' })}
        </Line>
      )
    case 'left-out':
      return (
        <Line icon={<AlertTriangle size={12} />} tone="warn full">
          {t('The folder {path} does not exist, so the task goes on without it.', { path: entry.text ?? '' })}
        </Line>
      )
    case 'old-path':
      return (
        <Line icon={<AlertTriangle size={12} />} tone="warn full">
          {t('The check script still names the old folder {path}. If it should look in the new one, ask for a new task card.', { path: entry.text ?? '' })}
        </Line>
      )
    case 'error':
      return (
        <Line icon={<XCircle size={12} />} tone="err">
          {text}
        </Line>
      )
  }
}

/** The side chat of one employee, with a pending task card at the end. */
export function EmployeeChat({ e }: { e: Employee }) {
  const t = useT()
  const entries = useStore((s) => s.employeeChats[e.id])
  const sendWith = useStore((s) => s.prefs?.sendWith)
  const [text, setText] = useState('')
  const ref = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const scrolled = useRef(0)

  useEffect(() => {
    stick.current = true
    scrolled.current = 0
    loadChat(e.id)
  }, [e.id])

  useLayoutEffect(() => {
    if (stick.current && ref.current) ref.current.scrollTop = ref.current.scrollHeight
  })

  // A new card taller than the window is read from its top, not from Start.
  const proposal = e.proposal ? JSON.stringify(e.proposal) : ''
  useLayoutEffect(() => {
    const el = ref.current
    const card = el?.querySelector<HTMLElement>('.task-card.pending')
    if (!el || !card || card.offsetHeight <= el.clientHeight) return
    stick.current = false
    el.scrollTop += card.getBoundingClientRect().top - el.getBoundingClientRect().top - 4
  }, [proposal, !!entries])

  // Replies reveal themselves without re-rendering the list.
  useEffect(() => {
    const el = ref.current
    if (!el?.firstElementChild) return
    const ro = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight
    })
    ro.observe(el.firstElementChild)
    return () => ro.disconnect()
  }, [])

  const send = async () => {
    const message = text.trim()
    if (!message) return
    setText('')
    stick.current = true
    if (!(await sendToEmployee(e.id, message))) setText(message)
  }

  const placeholder = e.question
    ? t('Answer its question…')
    : e.phase === 'intake'
      ? t('Answer its questions, or add details…')
      : e.phase === 'done' || e.phase === 'stopped'
        ? t('Ask about it, or ask for a new task card…')
        : t('Ask about progress, or instruct it…')

  const last = entries?.at(-1)
  return (
    <div className="emp-chat">
      <div
        className="emp-chat-scroll"
        ref={ref}
        onScroll={(ev) => {
          const el = ev.currentTarget
          // Tight, so the top of a tall card does not count as the bottom. Only
          // scrolling up lets go: a card that grew after a scroll to the bottom,
          // before its scroll event, is not the user moving away.
          if (el.scrollHeight - el.scrollTop - el.clientHeight < 8) stick.current = true
          else if (el.scrollTop < scrolled.current) stick.current = false
          scrolled.current = el.scrollTop
        }}
      >
        <div className="column">
          {!entries && <Spinner />}
          {entries?.map((c) =>
            c.role === 'user' ? (
              <div key={c.id} className="msg-user">
                <div className="bubble">{c.text}</div>
              </div>
            ) : c.role === 'employee' ? (
              <Reply key={c.id} entry={c} />
            ) : (
              <System key={c.id} entry={c} />
            )
          )}
          {e.replying && !(last?.role === 'employee' && last.streaming) && (
            <div className="row small muted emp-replying">
              <Spinner size={12} /> <span className="shimmer">{t('Replying…')}</span>
            </div>
          )}
          {proposal && <TaskCardView key={proposal} e={e} card={e.proposal!} pending />}
        </div>
      </div>
      <div className="emp-composer">
        <textarea
          rows={1}
          value={text}
          maxLength={20_000}
          placeholder={placeholder}
          onChange={(ev) => setText(ev.target.value)}
          onKeyDown={(ev) => {
            if (ev.key === 'Escape' && e.replying && !ev.nativeEvent.isComposing) {
              ev.preventDefault()
              return stopReply(e.id)
            }
            const mod = ev.metaKey || ev.ctrlKey
            const sendNow = sendWith === 'mod-enter' ? ev.key === 'Enter' && mod : ev.key === 'Enter' && !ev.shiftKey && !ev.altKey
            if (sendNow && !ev.nativeEvent.isComposing) {
              ev.preventDefault()
              void send()
            }
          }}
        />
        {e.replying && (
          <button className="send stop" title={t('Stop (Esc)')} onClick={() => stopReply(e.id)}>
            <Square size={12} fill="currentColor" />
          </button>
        )}
        {(!e.replying || !!text.trim()) && (
          <button className="send" title={t('Send')} disabled={!text.trim()} onClick={() => void send()}>
            <ArrowUp size={15} />
          </button>
        )}
      </div>
    </div>
  )
}
