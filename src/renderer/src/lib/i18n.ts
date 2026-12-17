// UI translation. Keys are the English strings themselves, so a missing
// translation falls back to readable English. `{name}` placeholders are
// filled from the params object.

import { useCallback } from 'react'
import type { Language } from '../../../shared/ipc'
import zh from './locales/zh'
import { get, useStore } from './store'

export type Lang = 'zh' | 'en'
export type TFn = (key: string, params?: Record<string, string | number>) => string

export function resolveLang(pref?: Language | null): Lang {
  if (pref === 'zh' || pref === 'en') return pref
  const nav = typeof navigator !== 'undefined' ? navigator.language : ''
  return nav.toLowerCase().startsWith('zh') ? 'zh' : 'en'
}

export function translate(lang: Lang, key: string, params?: Record<string, string | number>): string {
  const s = lang === 'zh' ? (zh[key] ?? key) : key
  if (!params) return s
  return s.replace(/\{(\w+)\}/g, (m, k) => (k in params ? String(params[k]) : m))
}

/** Translate outside React (toasts, notices). Uses the current preference. */
export const t: TFn = (key, params) => translate(resolveLang(get().prefs?.language), key, params)

/** Translate inside a component; re-renders when the language changes. */
export function useT(): TFn {
  const lang = useStore((s) => resolveLang(s.prefs?.language))
  return useCallback((key, params) => translate(lang, key, params), [lang])
}

export function useLang(): Lang {
  return useStore((s) => resolveLang(s.prefs?.language))
}

/** Marks a static string as a translation key; translated where it is shown. */
export const tk = (key: string) => key

/**
 * Translate a name or description that kiro-cli sends for a session option
 * (modes, effort levels, autopilot…). Unknown text, such as model names and
 * custom agents, is shown unchanged.
 */
export function useTc(): (s: string | null | undefined) => string {
  const lang = useLang()
  return useCallback((s) => {
    if (!s) return ''
    return lang === 'zh' ? (zh['cfg:' + s] ?? s) : s
  }, [lang])
}
