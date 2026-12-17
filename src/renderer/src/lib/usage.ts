// Account usage from `_kiro/account/getUsage`, the same call the TUI's /usage
// panel makes. Pure functions only, so the parsing runs under `node --test`.

export interface CreditBreakdown {
  displayName: string
  used: number
  limit: number
  hasLimit: boolean
  currentOverages: number
  overageRate: number | null
  overageCharges: number
  currency: string | null
}

export interface BonusCredit {
  name: string
  used: number
  total: number
  daysUntilExpiry: number | null
}

export interface UsageSnapshot {
  planName: string
  billingCycleReset: string | null
  isEnterprise: boolean
  overageCapable: boolean
  overagesEnabled: boolean
  breakdowns: CreditBreakdown[]
  bonusCredits: BonusCredit[]
  addOnCredits: unknown[]
}

/** The credit meter shown in the header: the breakdown named "Credits", else the first limited one. */
export interface CreditMeter {
  used: number
  limit: number
  remaining: number
  percent: number
}

const num = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null)

/**
 * Turn the `_kiro/account/getUsage` result into a snapshot. Throws when the
 * server reports failure, so callers can show its message.
 */
export function parseUsage(raw: any): UsageSnapshot {
  if (raw && raw.success === false) throw new Error(str(raw.message) || 'Usage request failed')
  const d = raw?.data ?? raw ?? {}
  const breakdowns: CreditBreakdown[] = (Array.isArray(d.usageBreakdowns) ? d.usageBreakdowns : []).map((b: any) => ({
    displayName: str(b?.displayName) || str(b?.resourceType) || 'Usage',
    used: num(b?.used),
    limit: num(b?.limit),
    hasLimit: b?.hasLimit !== false,
    currentOverages: num(b?.currentOverages),
    overageRate: typeof b?.overageRate === 'number' ? b.overageRate : null,
    overageCharges: num(b?.overageCharges),
    currency: str(b?.currency)
  }))
  const bonusCredits: BonusCredit[] = (Array.isArray(d.bonusCredits) ? d.bonusCredits : []).map((b: any) => ({
    name: str(b?.name) || 'Bonus credits',
    used: num(b?.used),
    total: num(b?.total),
    daysUntilExpiry: typeof b?.daysUntilExpiry === 'number' ? b.daysUntilExpiry : null
  }))
  return {
    planName: str(d.planName) || 'Unknown',
    billingCycleReset: str(d.billingCycleReset),
    isEnterprise: d.isEnterprise === true,
    overageCapable: d.overageCapable === true,
    overagesEnabled: d.overagesEnabled === true,
    breakdowns,
    bonusCredits,
    addOnCredits: Array.isArray(d.addOnCredits) ? d.addOnCredits : []
  }
}

export function creditMeter(s: UsageSnapshot): CreditMeter | null {
  const b = s.breakdowns.find((x) => /^credits?$/i.test(x.displayName.trim())) ?? s.breakdowns.find((x) => x.hasLimit && x.limit > 0)
  if (!b || !b.hasLimit || b.limit <= 0) return null
  const remaining = Math.max(0, b.limit - b.used)
  const percent = Math.min(100, Math.max(0, (b.used / b.limit) * 100))
  return { used: b.used, limit: b.limit, remaining, percent }
}

/** Compact number for the header; keeps one decimal below 100 so small amounts stay readable. */
export function fmtCredits(n: number): string {
  if (!Number.isFinite(n)) return '–'
  if (Math.abs(n) >= 100) return Math.round(n).toLocaleString()
  return (Math.round(n * 10) / 10).toString()
}

