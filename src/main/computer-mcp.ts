// A stdio MCP server that lets the agent see and operate this Mac: take a
// screenshot, move and click the mouse, scroll, type and press keys.
//
// It runs as its own process (Electron in Node mode), started by kiro-cli
// because the app lists it in `mcpServers` when a session opens. Everything
// goes through macOS built-ins: `screencapture`, `sips` and JXA (osascript
// with the CoreGraphics bridge), so nothing native has to be compiled.
//
// macOS attributes Screen Recording and Accessibility to the app that started
// the process chain, so the permissions belong to Super Claude itself.

import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// ---------------------------------------------------------------------------
// macOS helpers

function run(cmd: string, args: string[], timeout = 15000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim()))
      else resolve(stdout.trim())
    })
  })
}

/** Runs a JXA script. `argv` reaches the script's `run(argv)` as strings. */
function jxa(script: string, ...argv: string[]): Promise<string> {
  return run('osascript', ['-l', 'JavaScript', '-e', script, ...argv])
}

const PRELUDE = `
ObjC.import('CoreGraphics'); ObjC.import('AppKit');
ObjC.bindFunction('CGPreflightScreenCaptureAccess', ['bool', []]);
ObjC.bindFunction('CGEventKeyboardSetUnicodeString', ['void', ['void *', 'unsigned long', 'void *']]);
function post(e) { $.CGEventPost($.kCGHIDEventTap, e); }
function sleep(ms) { $.NSThread.sleepForTimeInterval(ms / 1000); }
function cursor() { var p = $.CGEventGetLocation($.CGEventCreate($())); return { x: p.x, y: p.y }; }
function need() { if (!$.AXIsProcessTrusted()) throw new Error('NO_ACCESSIBILITY'); }
`

const INFO = `${PRELUDE}
function run() {
  var f = $.NSScreen.mainScreen.frame;
  var app = $.NSWorkspace.sharedWorkspace.frontmostApplication;
  return JSON.stringify({
    width: f.size.width, height: f.size.height, cursor: cursor(),
    app: app ? app.localizedName.js : null,
    accessibility: $.AXIsProcessTrusted(), screen: $.CGPreflightScreenCaptureAccess()
  });
}`

// Mouse event types: left down/up 1/2, right 3/4, other 25/26, moved 5,
// left dragged 6. Button numbers: left 0, right 1, middle 2.
const MOUSE = `${PRELUDE}
function run(argv) {
  need();
  var a = JSON.parse(argv[0]);
  var flags = a.flags || 0;
  function ev(type, x, y, button) { var e = $.CGEventCreateMouseEvent($(), type, { x: x, y: y }, button); if (flags) $.CGEventSetFlags(e, flags); return e; }
  if (a.op === 'move') { post(ev(5, a.x, a.y, 0)); return 'ok'; }
  if (a.op === 'click') {
    var b = { left: [1, 2, 0], right: [3, 4, 1], middle: [25, 26, 2] }[a.button || 'left'];
    post(ev(5, a.x, a.y, 0)); sleep(30);
    for (var i = 1; i <= (a.count || 1); i++) {
      var d = ev(b[0], a.x, a.y, b[2]); $.CGEventSetIntegerValueField(d, $.kCGMouseEventClickState, i); post(d);
      var u = ev(b[1], a.x, a.y, b[2]); $.CGEventSetIntegerValueField(u, $.kCGMouseEventClickState, i); post(u);
      sleep(40);
    }
    return 'ok';
  }
  if (a.op === 'drag') {
    post(ev(5, a.x, a.y, 0)); sleep(30);
    post(ev(1, a.x, a.y, 0)); sleep(60);
    var steps = 20;
    for (var s = 1; s <= steps; s++) { post(ev(6, a.x + (a.x2 - a.x) * s / steps, a.y + (a.y2 - a.y) * s / steps, 0)); sleep(12); }
    post(ev(2, a.x2, a.y2, 0));
    return 'ok';
  }
  if (a.op === 'scroll') {
    if (a.x != null) { post(ev(5, a.x, a.y, 0)); sleep(30); }
    // Line units; positive dy scrolls content down, like a wheel turned towards you.
    post($.CGEventCreateScrollWheelEvent2($(), 1, 2, -a.dy, -a.dx, 0));
    return 'ok';
  }
  throw new Error('unknown op ' + a.op);
}`

const KEYS = `${PRELUDE}
function run(argv) {
  need();
  var a = JSON.parse(argv[0]);
  if (a.op === 'type') {
    // Chunks keep each synthetic event short; some apps drop long ones.
    var s = a.text, step = 16;
    for (var i = 0; i < s.length; i += step) {
      var part = s.slice(i, i + step);
      if (/[\\uD800-\\uDBFF]$/.test(part)) part = s.slice(i, i + step + 1), i++;
      var d = $.NSString.alloc.initWithString(part).dataUsingEncoding($.NSUTF16LittleEndianStringEncoding);
      [true, false].forEach(function (down) {
        var e = $.CGEventCreateKeyboardEvent($(), 0, down);
        $.CGEventKeyboardSetUnicodeString(e, d.length / 2, d.bytes);
        post(e);
      });
      sleep(15);
    }
    return 'ok';
  }
  for (var r = 0; r < (a.repeat || 1); r++) {
    [true, false].forEach(function (down) {
      var e = $.CGEventCreateKeyboardEvent($(), a.code, down);
      $.CGEventSetFlags(e, a.flags || 0);
      post(e);
    });
    sleep(30);
  }
  return 'ok';
}`

const WINDOWS = `${PRELUDE}
function run() {
  var list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, 0))) || [];
  return JSON.stringify(list.filter(function (w) { return w.kCGWindowLayer === 0 && w.kCGWindowBounds.Width > 40; }).map(function (w) {
    var b = w.kCGWindowBounds;
    return { app: w.kCGWindowOwnerName, title: w.kCGWindowName || '', x: b.X, y: b.Y, width: b.Width, height: b.Height };
  }));
}`

const MODS: Record<string, number> = {
  cmd: 0x100000, command: 0x100000, meta: 0x100000, super: 0x100000,
  shift: 0x20000,
  alt: 0x80000, option: 0x80000, opt: 0x80000,
  ctrl: 0x40000, control: 0x40000,
  fn: 0x800000
}

// macOS virtual key codes (ANSI layout).
const KEYCODES: Record<string, number> = {
  a: 0, s: 1, d: 2, f: 3, h: 4, g: 5, z: 6, x: 7, c: 8, v: 9, b: 11, q: 12, w: 13, e: 14, r: 15, y: 16, t: 17,
  '1': 18, '2': 19, '3': 20, '4': 21, '6': 22, '5': 23, '=': 24, '9': 25, '7': 26, '-': 27, '8': 28, '0': 29,
  ']': 30, o: 31, u: 32, '[': 33, i: 34, p: 35, l: 37, j: 38, "'": 39, k: 40, ';': 41, '\\': 42, ',': 43, '/': 44,
  n: 45, m: 46, '.': 47, '`': 50,
  enter: 36, return: 36, tab: 48, space: 49, backspace: 51, delete: 51, escape: 53, esc: 53,
  forwarddelete: 117, home: 115, end: 119, pageup: 116, pagedown: 121,
  left: 123, right: 124, down: 125, up: 126,
  f1: 122, f2: 120, f3: 99, f4: 118, f5: 96, f6: 97, f7: 98, f8: 100, f9: 101, f10: 109, f11: 103, f12: 111
}

export function parseCombo(combo: string): { code: number; flags: number } {
  const parts = combo.toLowerCase().replace(/\s+/g, '').split('+').filter(Boolean)
  let flags = 0
  let code: number | undefined
  for (const p of parts) {
    if (p in MODS) flags |= MODS[p]
    else if (p in KEYCODES && code === undefined) code = KEYCODES[p]
    else throw new Error(`Unknown key "${p}" in "${combo}"`)
  }
  if (code === undefined) throw new Error(`"${combo}" has no key besides modifiers`)
  return { code, flags }
}

// ---------------------------------------------------------------------------
// Screen state

const MAX_WIDTH = 1440

/** Image pixels per screen point in the latest screenshot. Coordinates from the model are in image pixels. */
let scale = 1
let lastShot: { width: number; height: number } | null = null

async function info() {
  return JSON.parse(await jxa(INFO)) as {
    width: number
    height: number
    cursor: { x: number; y: number }
    app: string | null
    accessibility: boolean
    screen: boolean
  }
}

async function screenshot() {
  const i = await info()
  const dir = mkdtempSync(join(tmpdir(), 'sc-shot-'))
  try {
    const raw = join(dir, 'raw.png')
    const out = join(dir, 'shot.jpg')
    try {
      // -x: no sound; -m: main display only; -C: include the cursor.
      await run('screencapture', ['-x', '-m', '-C', '-t', 'png', raw])
      readFileSync(raw)
    } catch {
      throw new Error(
        'Could not capture the screen. Allow Super Claude under System Settings > Privacy & Security > Screen & System Audio Recording, then restart Super Claude.'
      )
    }
    const width = Math.round(Math.min(i.width, MAX_WIDTH))
    await run('sips', ['--resampleWidth', String(width), '-s', 'format', 'jpeg', '-s', 'formatOptions', '70', raw, '--out', out])
    scale = width / i.width
    lastShot = { width, height: Math.round(i.height * scale) }
    const note =
      `Screenshot ${lastShot.width}x${lastShot.height} px of the main display. ` +
      `Use these pixel coordinates for click, move_mouse, drag and scroll. ` +
      `Frontmost app: ${i.app ?? 'unknown'}. Cursor at (${Math.round(i.cursor.x * scale)}, ${Math.round(i.cursor.y * scale)}).` +
      (i.accessibility ? '' : ' Note: Accessibility is not allowed yet, so input actions will fail.')
    return { data: readFileSync(out).toString('base64'), note }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Converts screenshot pixels to screen points and rejects points off the screen. */
function toScreen(x: unknown, y: unknown): { x: number; y: number } {
  if (typeof x !== 'number' || typeof y !== 'number' || !isFinite(x) || !isFinite(y)) throw new Error('x and y must be numbers')
  if (lastShot && (x < 0 || y < 0 || x > lastShot.width || y > lastShot.height)) {
    throw new Error(`(${x}, ${y}) is outside the ${lastShot.width}x${lastShot.height} screenshot`)
  }
  return { x: x / scale, y: y / scale }
}

async function input(script: string, args: object) {
  try {
    await jxa(script, JSON.stringify(args))
  } catch (e: any) {
    if (/NO_ACCESSIBILITY/.test(e.message)) {
      throw new Error('Super Claude is not allowed to control the computer. Allow it under System Settings > Privacy & Security > Accessibility, then try again.')
    }
    throw e
  }
}

// ---------------------------------------------------------------------------
// Tools

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }

const point = { x: { type: 'number', description: 'X in screenshot pixels' }, y: { type: 'number', description: 'Y in screenshot pixels' } }
const modifiers = {
  type: 'array',
  items: { type: 'string', enum: ['cmd', 'shift', 'alt', 'ctrl'] },
  description: 'Modifier keys held during the action'
}

const tools: {
  name: string
  description: string
  inputSchema: object
  annotations?: object
  call: (a: any) => Promise<Content[]>
}[] = [
  {
    name: 'screenshot',
    description:
      'Capture the main display. Returns the image plus its size, the frontmost app and the cursor position. Take one before acting and again after, to check the result.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    call: async () => {
      const s = await screenshot()
      return [
        { type: 'image', data: s.data, mimeType: 'image/jpeg' },
        { type: 'text', text: s.note }
      ]
    }
  },
  {
    name: 'click',
    description: 'Move the mouse to a point from the latest screenshot and click.',
    inputSchema: {
      type: 'object',
      properties: {
        ...point,
        button: { type: 'string', enum: ['left', 'right', 'middle'], default: 'left' },
        count: { type: 'integer', minimum: 1, maximum: 3, default: 1, description: '2 for a double-click' },
        modifiers
      },
      required: ['x', 'y']
    },
    call: async (a) => {
      const p = toScreen(a.x, a.y)
      await input(MOUSE, { op: 'click', ...p, button: a.button, count: Math.min(3, Math.max(1, a.count || 1)), flags: flagsOf(a.modifiers) })
      return [{ type: 'text', text: `Clicked ${a.button || 'left'} at (${a.x}, ${a.y}).` }]
    }
  },
  {
    name: 'move_mouse',
    description: 'Move the mouse to a point from the latest screenshot without clicking (for hover menus and tooltips).',
    inputSchema: { type: 'object', properties: point, required: ['x', 'y'] },
    call: async (a) => {
      await input(MOUSE, { op: 'move', ...toScreen(a.x, a.y) })
      return [{ type: 'text', text: `Mouse at (${a.x}, ${a.y}).` }]
    }
  },
  {
    name: 'drag',
    description: 'Press the left button at one point, drag to another and release.',
    inputSchema: {
      type: 'object',
      properties: { x: point.x, y: point.y, to_x: point.x, to_y: point.y },
      required: ['x', 'y', 'to_x', 'to_y']
    },
    call: async (a) => {
      const from = toScreen(a.x, a.y)
      const to = toScreen(a.to_x, a.to_y)
      await input(MOUSE, { op: 'drag', x: from.x, y: from.y, x2: to.x, y2: to.y })
      return [{ type: 'text', text: `Dragged from (${a.x}, ${a.y}) to (${a.to_x}, ${a.to_y}).` }]
    }
  },
  {
    name: 'scroll',
    description: 'Scroll by lines, optionally after moving the mouse over the area to scroll. Positive dy scrolls down, positive dx scrolls right.',
    inputSchema: {
      type: 'object',
      properties: { ...point, dx: { type: 'integer', default: 0 }, dy: { type: 'integer', default: 0 } }
    },
    call: async (a) => {
      const p = a.x != null && a.y != null ? toScreen(a.x, a.y) : {}
      const clamp = (n: unknown) => Math.max(-50, Math.min(50, Math.round(Number(n) || 0)))
      await input(MOUSE, { op: 'scroll', ...p, dx: clamp(a.dx), dy: clamp(a.dy) })
      return [{ type: 'text', text: `Scrolled dx=${clamp(a.dx)} dy=${clamp(a.dy)}.` }]
    }
  },
  {
    name: 'type_text',
    description: 'Type text into the focused field, as if from the keyboard. Any language works. Click the field first. Use press_key for Enter, Tab and shortcuts.',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    call: async (a) => {
      if (typeof a.text !== 'string' || !a.text) throw new Error('text is required')
      if (a.text.length > 5000) throw new Error('text is limited to 5000 characters per call')
      await input(KEYS, { op: 'type', text: a.text })
      return [{ type: 'text', text: `Typed ${a.text.length} characters.` }]
    }
  },
  {
    name: 'press_key',
    description:
      'Press a key or shortcut, e.g. "enter", "escape", "tab", "cmd+t", "cmd+shift+4", "down". Keys: letters, digits, punctuation, enter, tab, space, backspace, forwarddelete, escape, arrows (up/down/left/right), home, end, pageup, pagedown, f1-f12. Modifiers: cmd, shift, alt, ctrl, fn.',
    inputSchema: {
      type: 'object',
      properties: { key: { type: 'string' }, repeat: { type: 'integer', minimum: 1, maximum: 50, default: 1 } },
      required: ['key']
    },
    call: async (a) => {
      const { code, flags } = parseCombo(String(a.key || ''))
      await input(KEYS, { op: 'key', code, flags, repeat: Math.min(50, Math.max(1, a.repeat || 1)) })
      return [{ type: 'text', text: `Pressed ${a.key}${a.repeat > 1 ? ` x${a.repeat}` : ''}.` }]
    }
  },
  {
    name: 'list_windows',
    description: 'List visible windows with their app, title and bounds in screenshot pixels.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    call: async () => {
      if (!lastShot) await info().then((i) => (scale = Math.min(i.width, MAX_WIDTH) / i.width))
      const list = JSON.parse(await jxa(WINDOWS)) as { app: string; title: string; x: number; y: number; width: number; height: number }[]
      const r = (n: number) => Math.round(n * scale)
      const text = list.map((w) => `${w.app}${w.title ? ` — ${w.title}` : ''}: x=${r(w.x)} y=${r(w.y)} ${r(w.width)}x${r(w.height)}`).join('\n')
      return [{ type: 'text', text: text || 'No windows.' }]
    }
  },
  {
    name: 'open_app',
    description: 'Open or bring to front an application by name, e.g. "Safari" or "System Settings".',
    inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    call: async (a) => {
      const name = String(a.name || '').trim()
      if (!name || name.startsWith('-')) throw new Error('name is required')
      await run('open', ['-a', name])
      return [{ type: 'text', text: `Opened ${name}.` }]
    }
  }
]

function flagsOf(list: unknown): number {
  if (!Array.isArray(list)) return 0
  return list.reduce((f, m) => f | (MODS[String(m).toLowerCase()] || 0), 0)
}

// ---------------------------------------------------------------------------
// JSON-RPC over stdio

function send(msg: object) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
}

async function handle(m: any) {
  const reply = (result: unknown) => m.id != null && send({ id: m.id, result })
  switch (m.method) {
    case 'initialize':
      return reply({
        protocolVersion: m.params?.protocolVersion || '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'computer', title: 'Computer use (Super Claude)', version: '1.0.0' },
        instructions:
          'Operate this Mac. Take a screenshot first, act with coordinates from that screenshot, then take another screenshot to confirm. Ask the user before sending messages, deleting data, buying anything or entering passwords.'
      })
    case 'ping':
      return reply({})
    case 'tools/list':
      return reply({ tools: tools.map(({ call: _c, ...t }) => t) })
    case 'tools/call': {
      const tool = tools.find((t) => t.name === m.params?.name)
      if (!tool) return send({ id: m.id, error: { code: -32602, message: `Unknown tool ${m.params?.name}` } })
      try {
        return reply({ content: await tool.call(m.params?.arguments || {}) })
      } catch (e: any) {
        return reply({ content: [{ type: 'text', text: e.message }], isError: true })
      }
    }
    default:
      if (m.id != null && m.method) send({ id: m.id, error: { code: -32601, message: `Method not found: ${m.method}` } })
  }
}

function main() {
  if (process.platform !== 'darwin') {
    process.stderr.write('computer use is only available on macOS\n')
  }
  let buf = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk: string) => {
    buf += chunk
    let nl: number
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (!line) continue
      let msg: any
      try {
        msg = JSON.parse(line)
      } catch {
        continue
      }
      // Calls run one at a time so input events never interleave.
      queue = queue.then(() => handle(msg)).catch(() => {})
    }
  })
  process.stdin.on('end', () => queue.finally(() => process.exit(0)))
}

let queue: Promise<unknown> = Promise.resolve()

if (process.env.SUPER_CLAUDE_COMPUTER_MCP === '1') main()
