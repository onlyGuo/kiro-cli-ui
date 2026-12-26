// Text from Office files (pptx, docx, xlsx) attached to a prompt. The agent's
// file tools read them as binary zip data, so the app pulls the text out and
// sends it along as embedded context.

import { readFile, stat } from 'node:fs/promises'
import { extname } from 'node:path'
import { inflateRawSync } from 'node:zlib'

const MAX_FILE = 80 * 1024 * 1024
const MAX_TEXT = 200_000

/** Reads the entries of a zip archive. ZIP64 is not supported. */
export function unzip(buf: Buffer): Map<string, () => Buffer> {
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('Not a zip archive')
  const count = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  const out = new Map<string, () => Buffer>()
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Bad zip directory')
    const method = buf.readUInt16LE(p + 10)
    const size = buf.readUInt32LE(p + 20)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const local = buf.readUInt32LE(p + 42)
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen)
    p += 46 + nameLen + extraLen + commentLen
    out.set(name, () => {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
      const data = buf.subarray(start, start + size)
      if (method === 0) return data
      if (method === 8) return inflateRawSync(data)
      throw new Error(`Unsupported zip compression ${method}`)
    })
  }
  return out
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : m
    }
    return ENTITIES[e] ?? m
  })
}

/** Text runs of a DrawingML or WordprocessingML part, one line per paragraph. */
function paragraphs(xml: string, para: string, run: string): string {
  const lines: string[] = []
  const runRe = new RegExp(`<${run}(?:\\s[^>]*)?>([^<]*)</${run}>|<w:tab/>|<w:br/>|<a:br/>`, 'g')
  for (const p of xml.split(`</${para}>`)) {
    let line = ''
    for (const m of p.matchAll(runRe)) line += m[1] !== undefined ? decode(m[1]) : m[0] === '<w:tab/>' ? '\t' : '\n'
    if (line.trim()) lines.push(line)
  }
  return lines.join('\n')
}

const num = (name: string) => Number(/(\d+)\.xml$/.exec(name)?.[1] ?? 0)

function pptx(z: Map<string, () => Buffer>): string {
  const slides = [...z.keys()].filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k)).sort((a, b) => num(a) - num(b))
  return slides
    .map((k) => {
      const n = num(k)
      let s = `## Slide ${n}\n${paragraphs(z.get(k)!().toString('utf8'), 'a:p', 'a:t')}`
      const notes = z.get(`ppt/notesSlides/notesSlide${n}.xml`)
      if (notes) {
        // Notes also hold the slide number placeholder; keep only real text.
        const text = paragraphs(notes().toString('utf8'), 'a:p', 'a:t')
          .split('\n')
          .filter((l) => l.trim() !== String(n))
          .join('\n')
        if (text.trim()) s += `\n\nNotes:\n${text}`
      }
      return s
    })
    .join('\n\n')
}

function docx(z: Map<string, () => Buffer>): string {
  const doc = z.get('word/document.xml')
  if (!doc) throw new Error('No word/document.xml')
  return paragraphs(doc().toString('utf8'), 'w:p', 'w:t')
}

function xlsx(z: Map<string, () => Buffer>): string {
  const shared: string[] = []
  const ss = z.get('xl/sharedStrings.xml')
  if (ss) for (const si of ss().toString('utf8').split('</si>')) shared.push(decode([...si.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((m) => m[1]).join('')))
  const wb = z.get('xl/workbook.xml')?.().toString('utf8') ?? ''
  const names = [...wb.matchAll(/<sheet\b[^>]*\bname="([^"]*)"/g)].map((m) => decode(m[1]))
  const sheets = [...z.keys()].filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k)).sort((a, b) => num(a) - num(b))
  return sheets
    .map((k, i) => {
      const rows: string[] = []
      for (const row of z.get(k)!().toString('utf8').split('</row>')) {
        const cells: string[] = []
        for (const c of row.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
          const attrs = c[1]
          const body = c[2] ?? ''
          const type = /\bt="(\w+)"/.exec(attrs)?.[1]
          const v = /<v>([^<]*)<\/v>/.exec(body)?.[1]
          if (type === 's' && v !== undefined) cells.push(shared[Number(v)] ?? '')
          else if (type === 'inlineStr') cells.push(decode([...body.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((m) => m[1]).join('')))
          else cells.push(v !== undefined ? decode(v) : '')
        }
        if (cells.some((x) => x !== '')) rows.push(cells.join('\t'))
      }
      return `## Sheet ${names[i] ?? i + 1}\n${rows.join('\n')}`
    })
    .join('\n\n')
}

const READERS: Record<string, (z: Map<string, () => Buffer>) => string> = { '.pptx': pptx, '.docx': docx, '.xlsx': xlsx }

/** File types this module can read. */
export function canExtract(path: string): boolean {
  return extname(path).toLowerCase() in READERS
}

/** The text of an Office file, or null for other types. Long text is cut. */
export async function extractText(path: string): Promise<{ text: string; truncated: boolean } | null> {
  const read = READERS[extname(path).toLowerCase()]
  if (!read) return null
  if ((await stat(path)).size > MAX_FILE) throw new Error('File is too large to read')
  const text = read(unzip(await readFile(path))).trim()
  return text.length > MAX_TEXT ? { text: text.slice(0, MAX_TEXT), truncated: true } : { text, truncated: false }
}
