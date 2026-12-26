import { Play, ShieldAlert } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import type { Employee, TaskCard, Trigger } from '../../../shared/employee'
import { api } from '../lib/api'
import { confirmCard, everyText } from '../lib/employees'
import { useT, type TFn } from '../lib/i18n'
import { Field, Spinner, Switch } from './ui'

function wakeRule(trigger: Trigger, t: TFn): string {
  const every = everyText(trigger.everySeconds, t)
  if (trigger.type === 'interval') return t('Wakes {every}', { every })
  if (trigger.type === 'files') {
    return t('Checks {paths} {every} and wakes when files are added, changed or removed', { paths: trigger.paths.join(', '), every })
  }
  return t('Runs the check script below {every} and wakes when it prints something', { every })
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="task-row">
      <div className="task-label">{label}</div>
      <div className="task-value">{children}</div>
    </div>
  )
}

/**
 * A task card. A pending one has the user's choices and the button that starts
 * it; key it by its content so a new proposal resets them.
 */
export function TaskCardView({ e, card, pending }: { e: Employee; card: TaskCard; pending?: boolean }) {
  const t = useT()
  const [runNow, setRunNow] = useState(card.runNow)
  const [computerUse, setComputerUse] = useState(card.computerUse)
  const [wakes, setWakes] = useState(String(card.maxWakesPerDay))
  const [credits, setCredits] = useState(String(card.maxCreditsPerDay))
  const [computer, setComputer] = useState(false)
  const [busy, setBusy] = useState(false)
  // A card that replaced another is not startable at once, so a click meant
  // for the old one does not start it.
  const [settling, setSettling] = useState(() => !!pending && e.proposalRev > 1)

  useEffect(() => {
    if (pending) void api.computer.status().then((s) => setComputer(s.supported))
  }, [pending])

  useEffect(() => {
    if (!settling) return
    const timer = setTimeout(() => setSettling(false), 1000)
    return () => clearTimeout(timer)
  }, [settling])

  const maxWakes = Number(wakes)
  const maxCredits = Number(credits)
  const valid = Number.isInteger(maxWakes) && maxWakes >= 1 && maxWakes <= 10_000 && maxCredits > 0 && maxCredits <= 100_000
  // Replaces the card of a task that is still going.
  const revision = !!e.card && e.phase !== 'done' && e.phase !== 'stopped'
  const action = !revision ? t('Start') : e.phase === 'paused' ? t('Apply and resume') : t('Apply changes')

  const start = async () => {
    setBusy(true)
    await confirmCard(e.id, { proposalRev: e.proposalRev, runNow, maxWakesPerDay: maxWakes, maxCreditsPerDay: maxCredits, ...(computer ? { computerUse } : {}) })
    setBusy(false)
  }

  return (
    <div className={`task-card ${pending ? 'pending' : ''}`}>
      <div className="task-card-kicker">{pending ? t('Task card to confirm') : t('Current task card')}</div>
      <div className="task-card-title">{card.title}</div>
      <Row label={t('Task')}>
        <div className="task-goal">{card.goal}</div>
      </Row>
      <Row label={t('Type')}>{card.mode === 'once' ? t('One-time') : t('Continuous')}</Row>
      {card.trigger && <Row label={t('Wake rule')}>{wakeRule(card.trigger, t)}</Row>}
      {card.trigger?.type === 'script' && (
        <>
          <pre className="out task-script">{card.trigger.script}</pre>
          <div className="task-notice">
            <ShieldAlert size={14} />
            <span>{t('This check script runs directly under your account: permissions.yaml rules and the sandbox do not apply to it.')}</span>
          </div>
        </>
      )}
      {card.changeNote && <Row label={t('What counts as a change')}>{card.changeNote}</Row>}
      {card.mode === 'continuous' ? (
        <Row label={t('Stops watching when')}>{card.endsWhen || t('You stop it')}</Row>
      ) : (
        card.endsWhen && <Row label={t('Done when')}>{card.endsWhen}</Row>
      )}
      {pending ? (
        <div className="task-options">
          <Field label={t('Wakes per day, at most')}>
            <input className="input" type="number" min={1} max={10_000} value={wakes} onChange={(ev) => setWakes(ev.target.value)} />
          </Field>
          <Field label={t('Credits per day, at most')} desc={t('Checked before each wake, so one round can go over it. Side chat replies count too.')}>
            <input className="input" type="number" min={1} max={100_000} value={credits} onChange={(ev) => setCredits(ev.target.value)} />
          </Field>
          {card.mode === 'continuous' && (
            <Field label={t('Run once right away')}>
              <Switch on={runNow} onChange={setRunNow} />
            </Field>
          )}
          {computer && (
            <Field label={t('Allow computer control')} desc={t('Lets it see the screen and use the mouse and keyboard. Grant the macOS permissions in Settings first.')}>
              <Switch on={computerUse} onChange={setComputerUse} />
            </Field>
          )}
        </div>
      ) : (
        <Row label={t('Daily limits')}>
          {t('{wakes} wakes, {credits} credits', { wakes: card.maxWakesPerDay, credits: card.maxCreditsPerDay })}
          {card.computerUse && ` · ${t('Computer control allowed')}`}
        </Row>
      )}
      <div className="task-notice">
        <ShieldAlert size={14} />
        <span>
          {t('Runs unattended with full access: approvals are answered automatically. Your permissions.yaml deny rules still apply.')}
          {card.trigger && card.trigger.type !== 'interval' && (
            <>
              <br />
              {t('Text in watched files or script output can steer this agent, so only watch sources you trust.')}
            </>
          )}
        </span>
      </div>
      {pending && (
        <button className="btn accent task-start" disabled={busy || settling || !valid} onClick={start}>
          {busy ? <Spinner size={13} /> : <Play size={13} />} {action}
        </button>
      )}
    </div>
  )
}
