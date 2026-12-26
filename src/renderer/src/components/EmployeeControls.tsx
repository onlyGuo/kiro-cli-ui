import { Pause, Play, Square } from 'lucide-react'
import type { Employee } from '../../../shared/employee'
import { pauseEmployee, resumeEmployee, statusOf, stopEmployee } from '../lib/employees'
import { useT } from '../lib/i18n'
import { Spinner } from './ui'

export function StatusPill({ e }: { e: Employee }) {
  const t = useT()
  const { label, tone } = statusOf(e)
  return (
    <span className={`pill ${tone}`}>
      {e.run && e.phase !== 'stopped' ? <Spinner size={10} /> : <span className="dot" />}
      {t(label)}
    </span>
  )
}

/** Pause, resume and stop, as far as the employee's state allows. */
export function EmployeeControls({ e }: { e: Employee }) {
  const t = useT()
  // Paused, but still finishing its current step.
  const pausing = e.phase === 'paused' && e.run?.state === 'pausing'
  return (
    <>
      {(e.phase === 'active' || pausing) && (
        <button className="btn sm" title={pausing ? t('Do not wait for the current step') : t('Finish the current step, then pause')} onClick={() => pauseEmployee(e.id)}>
          <Pause size={13} /> {pausing ? t('Pause now') : t('Pause')}
        </button>
      )}
      {e.phase === 'paused' && (
        <button className="btn sm" onClick={() => resumeEmployee(e.id)}>
          <Play size={13} /> {t('Resume')}
        </button>
      )}
      {(e.phase === 'active' || e.phase === 'paused') && (
        <button className="btn sm danger" onClick={() => stopEmployee(e)}>
          <Square size={11} /> {t('Stop')}
        </button>
      )}
    </>
  )
}
