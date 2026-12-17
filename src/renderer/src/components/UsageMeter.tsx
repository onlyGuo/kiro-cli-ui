import { useEffect } from 'react'
import { refreshUsage } from '../lib/client'
import { useT } from '../lib/i18n'
import { set, useStore } from '../lib/store'
import { creditMeter, fmtCredits } from '../lib/usage'

const POLL_MS = 5 * 60_000

/**
 * Header meter for the account's credits: a bar plus "used · left".
 * Click opens the Usage panel. Reloads when the workspace connects, every
 * few minutes, and after each turn (the turn handler calls refreshUsage).
 */
export function UsageMeter({ cwd }: { cwd: string }) {
  const t = useT()
  const connStatus = useStore((s) => s.conns[s.connByCwd[cwd]]?.status)
  const usage = useStore((s) => s.usage)
  const inspector = useStore((s) => s.inspector)

  useEffect(() => {
    if (connStatus !== 'ready') return
    void refreshUsage(cwd)
    const timer = setInterval(() => void refreshUsage(cwd), POLL_MS)
    return () => clearInterval(timer)
  }, [connStatus, cwd])

  const open = () => set({ inspector: inspector === 'usage' ? null : 'usage' })
  const meter = usage.data ? creditMeter(usage.data) : null

  if (!meter) {
    if (!usage.error) return null
    return (
      <button className={`usage-meter ${inspector === 'usage' ? 'active' : ''}`} onClick={open} title={usage.error}>
        <span className="usage-text muted">{t('Usage unavailable')}</span>
      </button>
    )
  }

  const level = meter.percent >= 85 ? 'err' : meter.percent >= 65 ? 'warn' : ''
  const amount = (n: number) => `$${fmtCredits(n)}`
  const title = t('{plan}: {percent}% of credits used', { plan: usage.data!.planName, percent: Math.round(meter.percent) })
  return (
    <button
      className={`usage-meter ${inspector === 'usage' ? 'active' : ''}`}
      onClick={open}
      title={title}
    >
      <span className={`usage-track ${level}`}>
        <span className="usage-fill" style={{ width: `${meter.percent}%` }} />
      </span>
      <span className="usage-text">
        {t('Used {used} · {left} left', { used: amount(meter.used), left: amount(meter.remaining) })}
      </span>
    </button>
  )
}
