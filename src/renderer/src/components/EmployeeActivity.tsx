import { CheckCircle2, Circle, CircleDot } from 'lucide-react'
import { useEffect } from 'react'
import type { Employee, WakeOutcome } from '../../../shared/employee'
import { fmtMs } from '../lib/api'
import { clockText, engineText, loadWork, reasonText, unwatchWork, watchText } from '../lib/employees'
import { tk, useLang, useT } from '../lib/i18n'
import { useStore } from '../lib/store'
import { Transcript } from './Transcript'
import { Field, Spinner } from './ui'

const OUTCOMES: Record<WakeOutcome, [string, string]> = {
  running: [tk('In progress'), 'accent'],
  ok: [tk('Round done'), 'ok'],
  finished: [tk('Task finished'), 'ok'],
  asked: [tk('Asked you'), 'warn'],
  paused: [tk('Paused'), ''],
  stopped: [tk('Stopped'), ''],
  restarted: [tk('Restarted'), ''],
  'cut-off': [tk('Cut short'), 'warn'],
  error: [tk('Failed'), 'err']
}

export function EmployeeActivity({ e }: { e: Employee }) {
  const t = useT()
  const lang = useLang()
  // Counters roll over at local midnight, when the engine next touches them.
  const today = e.today.day === new Date().toLocaleDateString('sv') ? e.today : { wakes: 0, credits: 0 }
  const next = e.run
    ? t('Running now')
    : e.phase === 'active' && e.nextCheckAt
      ? clockText(e.nextCheckAt, lang)
      : t('Not scheduled')
  return (
    <div className="emp-activity">
      <div className="panel">
        <Field label={t('Next check')}>
          <span className="small emp-next">{next}</span>
        </Field>
        <Field label={t('Today')}>
          <span className="small">
            {t('{wakes} wakes, {credits} credits', { wakes: today.wakes, credits: today.credits })}
            {e.card && <span className="muted"> · {t('limits {wakes} / {credits}', { wakes: e.card.maxWakesPerDay, credits: e.card.maxCreditsPerDay })}</span>}
          </span>
        </Field>
        <Field label={t('All time')}>
          <span className="small">{t('{n} credits', { n: e.totalCredits })}</span>
        </Field>
      </div>

      {e.watchProblems?.map((p) => (
        <div key={`${p.problem}:${p.path}`} className="notice warning">
          {watchText(p, t)}
        </div>
      ))}

      {(e.run || !!e.plan?.length) && (
        <>
          <h3>{e.run ? t('Current work') : t('Latest plan')}</h3>
          {e.run && (
            <div className="small muted emp-now">
              <Spinner size={11} /> {e.run.step ?? reasonText(e.run.reason, t)}
            </div>
          )}
          {e.plan?.map((p, i) => (
            <div key={i} className={`plan-entry small ${p.status ?? ''}`}>
              {p.status === 'completed' ? <CheckCircle2 size={13} /> : p.status === 'in_progress' ? <CircleDot size={13} /> : <Circle size={13} />}
              <span>{p.content}</span>
            </div>
          ))}
        </>
      )}

      <h3>{t('Wake history')}</h3>
      {!e.wakes.length && <div className="muted small">{t('It has not been woken yet.')}</div>}
      {[...e.wakes].reverse().map((w, i) => (
        <div key={`${w.at}-${i}`} className="emp-wake">
          <div className="emp-wake-head">
            <span className="mono small muted">{clockText(w.at, lang)}</span>
            <span className="grow">{reasonText(w.reason, t)}</span>
            <span className={`pill ${OUTCOMES[w.outcome][1]}`}>{t(OUTCOMES[w.outcome][0])}</span>
          </div>
          <div className="small muted">
            {[t('{n} credits', { n: w.credits }), fmtMs(w.ms)].filter(Boolean).join(' · ')}
          </div>
          {w.summary && <div className="small emp-wake-summary">{engineText(w.summary, t)}</div>}
        </div>
      ))}

      <h3>{t('Progress notes')}</h3>
      {!e.progress.length && <div className="muted small">{t('No progress notes yet.')}</div>}
      {[...e.progress].reverse().map((p, i) => (
        <div key={`${p.at}-${i}`} className="emp-progress">
          <span className="mono small muted">{clockText(p.at, lang)}</span>
          <span>{p.summary}</span>
        </div>
      ))}
    </div>
  )
}

/** The worker's own session, rendered like a chat. */
export function EmployeeWork({ e }: { e: Employee }) {
  const t = useT()
  const work = useStore((s) => s.employeeWork[e.id])

  useEffect(() => {
    if (!e.workerSessionId) return
    void loadWork(e)
    return () => unwatchWork(e.id)
  }, [e.id, e.workerSessionId]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!e.workerSessionId) return <div className="empty muted small">{t('Nothing has run yet. The work session appears after the first wake.')}</div>
  if (!work) return <Spinner />
  return (
    <div className="emp-work">
      <Transcript session={{ ...work, running: !!e.run, turnStartedAt: e.run?.since }} />
    </div>
  )
}
