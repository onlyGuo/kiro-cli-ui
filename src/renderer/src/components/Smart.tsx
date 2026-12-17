import { useT } from '../lib/i18n'

// Generic renderer for JSON payloads whose exact shape is not documented
// (Kiro extension method results, MCP snapshots, CLI --format json output).

function label(k: string) {
  return k.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ')
}

function Prim({ v }: { v: unknown }) {
  const t = useT()
  if (v === null || v === undefined || v === '') return <span className="muted">—</span>
  if (typeof v === 'boolean') return <span className={`pill ${v ? 'ok' : ''}`}>{v ? t('yes') : t('no')}</span>
  if (typeof v === 'number') return <span className="mono">{Number.isInteger(v) ? v : v.toFixed(3)}</span>
  const s = String(v)
  return s.length > 200 ? <pre className="out">{s}</pre> : <span style={{ wordBreak: 'break-word' }}>{s}</span>
}

export function Smart({ v, depth = 0 }: { v: unknown; depth?: number }) {
  const t = useT()
  if (v === null || typeof v !== 'object') return <Prim v={v} />
  if (depth > 4) return <pre className="out">{JSON.stringify(v, null, 2)}</pre>
  if (Array.isArray(v)) {
    if (v.length === 0) return <span className="muted">{t('none')}</span>
    if (v.every((x) => x === null || typeof x !== 'object')) return <span>{v.map(String).join(', ')}</span>
    if (v.every((x) => x && typeof x === 'object' && !Array.isArray(x))) {
      const keys = [...new Set(v.flatMap((x) => Object.keys(x as object)))].filter((k) => k !== '_meta').slice(0, 7)
      return (
        <div style={{ overflowX: 'auto' }}>
          <table className="table">
            <thead>
              <tr>
                {keys.map((k) => (
                  <th key={k}>{label(k)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {v.map((row: any, i) => (
                <tr key={i}>
                  {keys.map((k) => (
                    <td key={k}>
                      <Smart v={row[k]} depth={depth + 1} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    }
    return <pre className="out">{JSON.stringify(v, null, 2)}</pre>
  }
  const entries = Object.entries(v as object).filter(([k]) => k !== '_meta')
  if (!entries.length) return <span className="muted">{t('empty')}</span>
  return (
    <div className="col" style={{ gap: 6 }}>
      {entries.map(([k, val]) => (
        <div key={k} style={val && typeof val === 'object' ? { display: 'block' } : { display: 'flex', gap: 10 }}>
          <div className="small muted" style={{ minWidth: 120, flex: 'none', textTransform: 'capitalize' }}>
            {label(k)}
          </div>
          <div style={{ minWidth: 0, flex: 1 }}>
            <Smart v={val} depth={depth + 1} />
          </div>
        </div>
      ))}
    </div>
  )
}
