import { ArrowLeft, BriefcaseBusiness, FolderOpen, PictureInPicture2, Plus, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Employee } from '../../../shared/employee'
import { EmployeeActivity, EmployeeWork } from '../components/EmployeeActivity'
import { EmployeeChat } from '../components/EmployeeChat'
import { EmployeeControls, StatusPill } from '../components/EmployeeControls'
import { TaskCardView } from '../components/TaskCardView'
import { Modal, Seg, Spinner } from '../components/ui'
import { api, basename, relTime } from '../lib/api'
import { addWorkspace, loadSession, refreshList, sessionListed } from '../lib/client'
import { createEmployee, employeeSessions, engineText, openSmallWindow, removeEmployee, watchText } from '../lib/employees'
import { useT } from '../lib/i18n'
import { get, set, toast, useStore, type HireFrom, type SessionSummary } from '../lib/store'

type Tab = 'chat' | 'card' | 'activity' | 'work'

function NewEmployee({ from, onClose, onCreated }: { from?: HireFrom; onClose: () => void; onCreated: () => void }) {
  const t = useT()
  const workspaces = useStore((s) => s.prefs?.workspaces ?? [])
  const activeCwd = useStore((s) => s.activeCwd)
  const sessions = useStore((s) => s.sessions)
  const employees = useStore((s) => s.employees)
  const [cwd, setCwd] = useState(() => {
    if (from) return from.cwd
    const usable = workspaces.filter((w) => w.trust !== 'untrusted')
    return (usable.find((w) => w.path === activeCwd) ?? usable[0])?.path ?? ''
  })
  const [task, setTask] = useState('')
  const [busy, setBusy] = useState(false)
  const [sessionId, setSessionId] = useState(from?.sessionId ?? '')
  const list = useStore((s) => s.lists[cwd])

  useEffect(() => {
    if (cwd) void refreshList(cwd)
  }, [cwd])
  const hidden = employeeSessions(employees)
  const choices: SessionSummary[] = (list?.items ?? []).filter((x) => !hidden.has(x.sessionId))
  // The one chosen in the sidebar stays listed while the list loads.
  if (from?.cwd === cwd && !choices.some((x) => x.sessionId === from.sessionId)) choices.unshift(from)
  const chosen = choices.find((x) => x.sessionId === sessionId)
  const titleOf = (x: SessionSummary) => sessions[x.sessionId]?.title || x.title || ''
  // Its history is still being written.
  const running = (x: SessionSummary) => !!sessions[x.sessionId]?.running
  const ready = !!cwd && !!task.trim() && !busy && !(chosen && running(chosen))

  const chooseWorkspace = (path: string) => {
    setCwd(path)
    setSessionId('')
  }
  const pick = async () => {
    const p = await api.dialog.pickFolder()
    if (!p) return
    await addWorkspace(p)
    chooseWorkspace(p)
  }
  // The hire under way. Closing the dialog (Cancel, Escape, a click outside) cancels it.
  const hiring = useRef<AbortController | null>(null)
  const cancel = () => {
    hiring.current?.abort()
    onClose()
  }
  const create = async () => {
    if (!ready) return
    setBusy(true)
    const { signal } = (hiring.current = new AbortController())
    const ok = await createEmployee(cwd, task.trim(), chosen && { sessionId: chosen.sessionId, title: titleOf(chosen) }, signal)
    // Cancelled: the dialog is gone.
    if (signal.aborted) return
    setBusy(false)
    if (!ok) return
    onCreated()
    onClose()
  }

  return (
    <Modal
      title={t('New digital employee')}
      onClose={cancel}
      footer={
        <>
          <button className="btn" onClick={cancel}>
            {t('Cancel')}
          </button>
          <button className="btn accent" disabled={!ready} onClick={create}>
            {busy && <Spinner size={13} />} {t('Create')}
          </button>
        </>
      }
    >
      <div className="col emp-new">
        <label className="label" htmlFor="emp-workspace">
          {t('Workspace')}
        </label>
        <div className="row">
          <select id="emp-workspace" className="select grow" value={cwd} onChange={(e) => chooseWorkspace(e.target.value)}>
            {!cwd && <option value="">{t('Choose a workspace')}</option>}
            {workspaces.map((w) => (
              <option key={w.path} value={w.path} disabled={w.trust === 'untrusted'}>
                {w.name}
                {w.trust === 'untrusted' ? ` (${t('untrusted')})` : ''}
              </option>
            ))}
          </select>
          <button className="btn" onClick={pick}>
            <FolderOpen size={14} /> {t('Choose folder…')}
          </button>
        </div>
        {workspaces.some((w) => w.trust === 'untrusted') && (
          <div className="small muted">{t('Untrusted workspaces cannot be chosen: a digital employee approves its own tool calls.')}</div>
        )}
        <label className="label" htmlFor="emp-source">
          {t('Continue from a session (optional)')}
        </label>
        <select id="emp-source" className="select" value={chosen ? sessionId : ''} onChange={(e) => setSessionId(e.target.value)}>
          <option value="">{t('None, start fresh')}</option>
          {choices.map((x) => (
            <option key={x.sessionId} value={x.sessionId} disabled={running(x)}>
              {[titleOf(x) || t('Untitled session'), relTime(x.updatedAt), running(x) ? t('running') : ''].filter(Boolean).join(' · ')}
            </option>
          ))}
        </select>
        {list?.error && !choices.length && (
          <div className="small muted" title={list.error}>
            {t('Sessions unavailable')}
          </div>
        )}
        {chosen && (
          <div className="small muted">
            {t('It gets a copy of this session as it is now. The original stays as it is, and later messages there are not copied. The history goes with every reply and wake, so a long session costs more credits.')}
          </div>
        )}
        <label className="label" htmlFor="emp-task">
          {t('Task')}
        </label>
        <textarea
          id="emp-task"
          className="textarea emp-task"
          autoFocus
          rows={5}
          maxLength={20_000}
          value={task}
          placeholder={chosen ? t('For example: carry on with the work in this session') : t('For example: watch ./inbox and summarize every new file into summary.md')}
          onChange={(e) => setTask(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) void create()
          }}
        />
        <div className="small muted">{t('It asks what it needs to know first. The task starts once you confirm its task card, and its tool requests are approved automatically, in the chat too.')}</div>
      </div>
    </Modal>
  )
}

/** Why it is waiting, or how it ended. */
function Banner({ e }: { e: Employee }) {
  const t = useT()
  if (e.question) return <div className="notice warning">{t('Waiting for your answer: {question}', { question: e.question })}</div>
  if (e.phase === 'paused' && (e.pauseReason === 'daily-wake-limit' || e.pauseReason === 'daily-credit-limit')) {
    return <div className="notice warning">{engineText(e.pauseReason, t)}</div>
  }
  if (e.phase === 'paused' && e.pauseReason === 'needs-user') return <div className="notice warning">{t('It needs you before it can go on. See the chat.')}</div>
  if (e.error) return <div className="notice error">{t('Last error: {error}', { error: engineText(e.error, t) })}</div>
  if (e.watchProblems?.length) return <div className="notice warning">{e.watchProblems.map((p) => watchText(p, t)).join('\n')}</div>
  if (e.waitingForComputer && e.phase === 'active') return <div className="notice">{t('Waiting for another digital employee to finish using the computer.')}</div>
  if (e.phase === 'done' && e.result) return <div className="notice">{t('Result: {result}', { result: e.result })}</div>
  return null
}

function CardTab({ e }: { e: Employee }) {
  const t = useT()
  return (
    <div className="emp-scroll">
      <div className="column">
        {e.proposal && <TaskCardView key={JSON.stringify(e.proposal)} e={e} card={e.proposal} pending />}
        {e.card && <TaskCardView e={e} card={e.card} />}
        {!e.card && !e.proposal && <div className="muted small">{t('No task card yet. Answer its questions in the chat.')}</div>}
      </div>
    </div>
  )
}

function Detail({ e, tab, setTab }: { e: Employee; tab: Tab; setTab: (tab: Tab) => void }) {
  const t = useT()
  const openSource = async () => {
    const { sessionId } = e.source!
    // kiro-cli opens a deleted session as an empty one, so see that it is still there.
    if (!get().sessions[sessionId] && !(await sessionListed(e.cwd, sessionId))) return toast(t('That session no longer exists'), 'warning')
    await loadSession(e.cwd, sessionId)
  }
  return (
    <section className="emp-detail">
      <div className="emp-head">
        <div className="emp-title">
          <span className="ellipsis" title={e.name}>
            {e.name}
          </span>
          <StatusPill e={e} />
        </div>
        <div className="emp-actions">
          <EmployeeControls e={e} />
          <button className="btn sm" onClick={() => openSmallWindow(e.id)}>
            <PictureInPicture2 size={13} /> {t('Chat window')}
          </button>
          <button className="icon-btn sm" title={t('Delete')} onClick={() => removeEmployee(e)}>
            <Trash2 size={14} />
          </button>
        </div>
      </div>
      <div className="emp-cwd ellipsis" title={e.cwd}>
        {e.cwd}
      </div>
      {e.source && (
        <div className="emp-source">
          <button className="ellipsis" title={t('Open the original session')} onClick={openSource}>
            {t('Inherited from: {title}', { title: e.source.title || t('Untitled session') })}
          </button>
        </div>
      )}
      <Banner e={e} />
      <div className="emp-tabs">
        <Seg
          value={tab}
          onChange={setTab}
          options={[
            { value: 'chat', label: t('Chat') },
            { value: 'card', label: t('Task card') },
            { value: 'activity', label: t('Activity') },
            { value: 'work', label: t('Work session') }
          ]}
        />
      </div>
      <div className="emp-tab">
        {tab === 'chat' && <EmployeeChat e={e} />}
        {tab === 'card' && <CardTab e={e} />}
        {tab === 'activity' && (
          <div className="emp-scroll">
            <div className="column">
              <EmployeeActivity e={e} />
            </div>
          </div>
        )}
        {tab === 'work' && <EmployeeWork e={e} />}
      </div>
    </section>
  )
}

export function EmployeesView() {
  const t = useT()
  const employees = useStore((s) => s.employees)
  const id = useStore((s) => s.employeeId)
  const hireFrom = useStore((s) => s.hireFrom)
  const selected = employees.find((e) => e.id === id) ?? employees[0]
  /** The New dialog, when open. */
  const [creating, setCreating] = useState<{ from?: HireFrom } | null>(null)
  const [tab, setTab] = useState<Tab>('chat')

  // Asked for from a session in the sidebar: taken once, so it cannot reopen.
  useEffect(() => {
    if (!hireFrom) return
    setCreating({ from: hireFrom })
    set({ hireFrom: null })
  }, [hireFrom])

  return (
    <div className="chat">
      <div className="header drag">
        <button className="icon-btn" onClick={() => set({ view: 'chat' })} title={t('Back to chat')}>
          <ArrowLeft size={16} />
        </button>
        <div className="header-title">{t('Digital employees')}</div>
        <div className="header-sub grow">{t('Long-running tasks that work on their own')}</div>
      </div>
      {!employees.length ? (
        <div className="empty">
          <div className="logo">
            <BriefcaseBusiness size={24} />
          </div>
          <h1>{t('Hire a digital employee')}</h1>
          <p className="muted emp-intro">
            {t('Give it a long-running task. It asks whether to do it once or keep watching, then works on its own when something happens. You can chat with it at any time.')}
          </p>
          <button className="btn accent" onClick={() => setCreating({})}>
            <Plus size={14} /> {t('New digital employee')}
          </button>
        </div>
      ) : (
        <div className="emp-body">
          <nav className="emp-list">
            <button className="btn" onClick={() => setCreating({})}>
              <Plus size={14} /> {t('New digital employee')}
            </button>
            {employees.map((e) => (
              <button key={e.id} className={`emp-item ${e.id === selected.id ? 'on' : ''}`} onClick={() => set({ employeeId: e.id })}>
                <span className="emp-item-name ellipsis">{e.name}</span>
                <span className="emp-item-sub">
                  <span className="muted small ellipsis grow">{basename(e.cwd)}</span>
                  <StatusPill e={e} />
                </span>
              </button>
            ))}
          </nav>
          <Detail key={selected.id} e={selected} tab={tab} setTab={setTab} />
        </div>
      )}
      {creating && <NewEmployee from={creating.from} onClose={() => setCreating(null)} onCreated={() => setTab('chat')} />}
    </div>
  )
}
