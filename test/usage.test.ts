import assert from 'node:assert/strict'
import { test } from 'node:test'
import { creditMeter, fmtCredits, parseUsage } from '../src/renderer/src/lib/usage.ts'

// Shape returned by `_kiro/account/getUsage` (kiro-cli 3.11).
const sample = {
  success: true,
  message: 'Plan: KIRO PRO | 1 usage breakdowns',
  data: {
    planName: 'KIRO PRO',
    billingCycleReset: '2027-01-01',
    overagesEnabled: false,
    isEnterprise: false,
    usageBreakdowns: [
      {
        resourceType: 'CREDIT',
        displayName: 'Credits',
        used: 342.89,
        limit: 1000,
        percentage: 34,
        currentOverages: 0,
        overageRate: 0.04,
        overageCharges: 0,
        currency: 'USD',
        hasLimit: true
      }
    ],
    bonusCredits: [{ name: 'Kiro re:Invent bonus credits', used: 0, total: 10000, daysUntilExpiry: 45 }],
    addOnCredits: [],
    overageCapable: true
  }
}

test('parses plan, reset date and breakdowns', () => {
  const s = parseUsage(sample)
  assert.equal(s.planName, 'KIRO PRO')
  assert.equal(s.billingCycleReset, '2027-01-01')
  assert.equal(s.overageCapable, true)
  assert.equal(s.overagesEnabled, false)
  assert.equal(s.breakdowns[0].displayName, 'Credits')
  assert.equal(s.breakdowns[0].used, 342.89)
  assert.equal(s.bonusCredits[0].daysUntilExpiry, 45)
})

test('header meter reports used, remaining and percent', () => {
  const m = creditMeter(parseUsage(sample))!
  assert.equal(m.used, 342.89)
  assert.equal(m.limit, 1000)
  assert.ok(Math.abs(m.remaining - 657.11) < 1e-9)
  assert.ok(Math.abs(m.percent - 34.289) < 1e-9)
})

test('remaining never goes below zero when overused', () => {
  const s = parseUsage({ data: { usageBreakdowns: [{ displayName: 'Credits', used: 1200, limit: 1000, hasLimit: true }] } })
  const m = creditMeter(s)!
  assert.equal(m.remaining, 0)
  assert.equal(m.percent, 100)
})

test('falls back to the first limited breakdown when none is named Credits', () => {
  const s = parseUsage({
    data: {
      usageBreakdowns: [
        { displayName: 'Requests', used: 5, limit: 50, hasLimit: true },
        { displayName: 'Other', used: 1, limit: 0, hasLimit: false }
      ]
    }
  })
  assert.equal(creditMeter(s)?.limit, 50)
})

test('no meter when no breakdown has a limit', () => {
  const s = parseUsage({ data: { usageBreakdowns: [{ displayName: 'Credits', used: 3, limit: 0, hasLimit: false }] } })
  assert.equal(creditMeter(s), null)
})

test('a failed response throws its message', () => {
  assert.throws(() => parseUsage({ success: false, message: 'Not logged in' }), /Not logged in/)
})

test('missing fields fall back to safe defaults', () => {
  const s = parseUsage({ success: true, data: {} })
  assert.equal(s.planName, 'Unknown')
  assert.equal(s.billingCycleReset, null)
  assert.deepEqual(s.breakdowns, [])
  assert.deepEqual(s.bonusCredits, [])
})

test('fmtCredits keeps one decimal for small amounts and rounds large ones', () => {
  assert.equal(fmtCredits(342.89), '343')
  assert.equal(fmtCredits(657.11), '657')
  assert.equal(fmtCredits(3.14159), '3.1')
  assert.equal(fmtCredits(0), '0')
})

