import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { crc32, deflateRawSync } from 'node:zlib'
import { canExtract, extractText } from '../src/main/extract.ts'

/** A minimal zip writer: deflated entries, no ZIP64. */
function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = []
  const dir: Buffer[] = []
  let off = 0
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text)
    const data = deflateRawSync(raw)
    const n = Buffer.from(name)
    const h = Buffer.alloc(30)
    h.writeUInt32LE(0x04034b50, 0)
    h.writeUInt16LE(8, 8)
    h.writeUInt32LE(crc32(raw), 14)
    h.writeUInt32LE(data.length, 18)
    h.writeUInt32LE(raw.length, 22)
    h.writeUInt16LE(n.length, 26)
    locals.push(h, n, data)
    const c = Buffer.alloc(46)
    c.writeUInt32LE(0x02014b50, 0)
    c.writeUInt16LE(8, 10)
    c.writeUInt32LE(crc32(raw), 16)
    c.writeUInt32LE(data.length, 20)
    c.writeUInt32LE(raw.length, 24)
    c.writeUInt16LE(n.length, 28)
    c.writeUInt32LE(off, 42)
    dir.push(c, n)
    off += h.length + n.length + data.length
  }
  const cd = Buffer.concat(dir)
  const e = Buffer.alloc(22)
  e.writeUInt32LE(0x06054b50, 0)
  e.writeUInt16LE(Object.keys(files).length, 8)
  e.writeUInt16LE(Object.keys(files).length, 10)
  e.writeUInt32LE(cd.length, 12)
  e.writeUInt32LE(off, 16)
  return Buffer.concat([...locals, cd, e])
}

const dir = mkdtempSync(join(tmpdir(), 'extract-'))
const save = (name: string, files: Record<string, string>) => {
  const p = join(dir, name)
  writeFileSync(p, zip(files))
  return p
}

test('pptx: slides in order, with notes', async () => {
  const p = save('deck.pptx', {
    'ppt/slides/slide10.xml': '<p:sld><a:p><a:r><a:t>Ten</a:t></a:r></a:p></p:sld>',
    'ppt/slides/slide2.xml': '<p:sld><a:p><a:r><a:t>Q3 </a:t></a:r><a:r><a:t>results &amp; plan</a:t></a:r></a:p><a:p><a:r><a:t>收入增长</a:t></a:r></a:p></p:sld>',
    'ppt/notesSlides/notesSlide2.xml': '<p:notes><a:p><a:r><a:t>Say hello</a:t></a:r></a:p><a:p><a:r><a:t>2</a:t></a:r></a:p></p:notes>'
  })
  const r = await extractText(p)
  assert.equal(r?.text, '## Slide 2\nQ3 results & plan\n收入增长\n\nNotes:\nSay hello\n\n## Slide 10\nTen')
  assert.equal(r?.truncated, false)
})

test('docx: paragraphs and tabs', async () => {
  const p = save('a.docx', {
    'word/document.xml': '<w:document><w:body><w:p><w:r><w:t>Hello</w:t></w:r><w:r><w:tab/><w:t xml:space="preserve"> world</w:t></w:r></w:p><w:p><w:r><w:t>&#x4E2D;文</w:t></w:r></w:p></w:body></w:document>'
  })
  assert.equal((await extractText(p))?.text, 'Hello\t world\n中文')
})

test('xlsx: shared and inline strings, numbers, sheet names', async () => {
  const p = save('b.xlsx', {
    'xl/workbook.xml': '<workbook><sheets><sheet name="Sales" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/sharedStrings.xml': '<sst><si><t>Name</t></si><si><t>Amount</t></si><si><r><t>Al</t></r><r><t>ice</t></r></si></sst>',
    'xl/worksheets/sheet1.xml':
      '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>42.5</v></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>Bob</t></is></c><c r="B3"/></row></sheetData></worksheet>'
  })
  assert.equal((await extractText(p))?.text, '## Sheet Sales\nName\tAmount\nAlice\t42.5\nBob')
})

test('other types are not extracted', async () => {
  assert.equal(canExtract('/x/a.PPTX'), true)
  assert.equal(canExtract('/x/a.pdf'), false)
  assert.equal(await extractText('/x/a.pdf'), null)
})
