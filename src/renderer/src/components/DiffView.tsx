import { structuredPatch } from 'diff'
import { FileDiff } from 'lucide-react'
import { useMemo, type ReactElement } from 'react'
import { api, relPath } from '../lib/api'
import { useT } from '../lib/i18n'

export function diffStats(oldText: string | null | undefined, newText: string) {
  const p = structuredPatch('a', 'b', oldText ?? '', newText ?? '', '', '', { context: 0 })
  let add = 0
  let del = 0
  for (const h of p.hunks) for (const l of h.lines) l[0] === '+' ? add++ : l[0] === '-' ? del++ : null
  return { add, del }
}

export function DiffView({ path, oldText, newText, cwd }: { path: string; oldText?: string | null; newText: string; cwd?: string }) {
  const t = useT()
  const { hunks, add, del } = useMemo(() => {
    const p = structuredPatch(path, path, oldText ?? '', newText ?? '', '', '', { context: 3 })
    let add = 0
    let del = 0
    for (const h of p.hunks) for (const l of h.lines) l[0] === '+' ? add++ : l[0] === '-' ? del++ : null
    return { hunks: p.hunks, add, del }
  }, [path, oldText, newText])

  const rows: ReactElement[] = []
  hunks.forEach((h, hi) => {
    if (hi > 0 || h.oldStart > 1) {
      rows.push(
        <tr key={`g${hi}`} className="gap">
          <td colSpan={3}>@@ -{h.oldStart},{h.oldLines} +{h.newStart},{h.newLines} @@</td>
        </tr>
      )
    }
    let o = h.oldStart
    let n = h.newStart
    h.lines.forEach((l, li) => {
      const t = l[0]
      const code = l.slice(1)
      if (t === '\\') return
      const cls = t === '+' ? 'add' : t === '-' ? 'del' : 'ctx'
      rows.push(
        <tr key={`${hi}-${li}`} className={cls}>
          <td className="ln">{t !== '+' ? o : ''}</td>
          <td className="ln">{t !== '-' ? n : ''}</td>
          <td className="code">{code}</td>
        </tr>
      )
      if (t !== '+') o++
      if (t !== '-') n++
    })
  })

  return (
    <div className="diff">
      <div className="diff-head">
        <FileDiff size={13} />
        <button className="loc grow ellipsis" style={{ textAlign: 'left' }} onClick={() => api.shell.reveal(path)} title={path}>
          {relPath(cwd, path)}
        </button>
        {oldText == null && <span className="pill">{t('new file')}</span>}
        <span className="add-n">+{add}</span>
        <span className="del-n">-{del}</span>
      </div>
      <div className="diff-body">
        <table>
          <tbody>{rows}</tbody>
        </table>
        {rows.length === 0 && <div className="muted small" style={{ padding: 8 }}>{t('No changes')}</div>}
      </div>
    </div>
  )
}
