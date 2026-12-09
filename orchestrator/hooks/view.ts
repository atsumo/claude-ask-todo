// Pure helpers: reading session files (docs/protocol.md) into the board, and the text helpers
// copied from ask-todo (hooks/register.tsx), which is a separate plugin folder.
import type { Item, Row } from '../types'

export const VERSION = 1
export const STALE_MS = 120_000

export type SessionFile = {
  sessionId: string
  label?: string
  cwd?: string
  herdrPaneId?: string
  updatedAt: number
  items: Item[]
}

const str = (v: unknown) => (typeof v === 'string' ? v : undefined)

export const parseSession = (text: string): SessionFile | undefined => {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return undefined
  }
  if (!raw || typeof raw !== 'object') return undefined
  const o = raw as Record<string, unknown>
  if (o.version !== VERSION || !str(o.sessionId) || typeof o.updatedAt !== 'number' || !Array.isArray(o.items)) {
    return undefined
  }
  const items = (o.items as unknown[]).filter(
    (it): it is Item =>
      !!it &&
      typeof it === 'object' &&
      typeof (it as Item).id === 'string' &&
      typeof (it as Item).text === 'string' &&
      ((it as Item).kind === 'question' || (it as Item).kind === 'todo'),
  )

  return {
    sessionId: o.sessionId as string,
    label: str(o.label),
    cwd: str(o.cwd),
    herdrPaneId: str(o.herdrPaneId),
    updatedAt: o.updatedAt,
    items,
  }
}

const baseName = (path: string) => path.replace(/\/+$/, '').split('/').pop() || path

export const board = (sessions: SessionFile[], now: number, ownSid: string): Row[] =>
  sessions
    .filter(s => now - s.updatedAt <= STALE_MS)
    .map(s => {
      const open = s.items.filter(one => !one.isDone)

      return {
        sid: s.sessionId,
        label: s.label || (s.cwd ? baseName(s.cwd) : '') || s.sessionId.slice(0, 8),
        isOwn: s.sessionId === ownSid,
        ...(s.herdrPaneId ? { herdrPaneId: s.herdrPaneId } : {}),
        updatedAt: s.updatedAt,
        questions: open.filter(one => one.kind === 'question'),
        todos: open.filter(one => one.kind === 'todo'),
      }
    })
    .filter(r => r.questions.length + r.todos.length > 0)
    .sort((a, b) => Number(b.questions.length > 0) - Number(a.questions.length > 0) || b.updatedAt - a.updatedAt)

export type Request = { action: 'answer'; itemId: string; value: string } | { action: 'done'; itemId: string }

export const inboxRequest = (req: Request, at: number) => ({ version: VERSION, ...req, from: 'orchestrator', at })

// Terminal cells, not code units: East Asian wide and fullwidth characters take two.
const cellsOf = (ch: string) => {
  const c = ch.codePointAt(0) ?? 0

  return (c >= 0x1100 && c <= 0x115f) ||
    (c >= 0x2e80 && c <= 0xa4cf) ||
    (c >= 0xac00 && c <= 0xd7a3) ||
    (c >= 0xf900 && c <= 0xfaff) ||
    (c >= 0xfe30 && c <= 0xfe4f) ||
    (c >= 0xff00 && c <= 0xff60) ||
    (c >= 0xffe0 && c <= 0xffe6) ||
    (c >= 0x1f300 && c <= 0x1faff) ||
    (c >= 0x20000 && c <= 0x3fffd)
    ? 2
    : 1
}
export const cells = (text: string) => [...text].reduce((n, ch) => n + cellsOf(ch), 0)

export const fit = (text: string, width: number) => {
  if (cells(text) <= width) return text
  let out = ''
  let used = 0
  for (const ch of text) {
    const w = cellsOf(ch)
    if (used + w > Math.max(1, width - 1)) break
    out += ch
    used += w
  }

  return `${out}…`
}

const URL_RE = /https?:\/\/[^\s<>()（）]+/g

export const splitLinks = (text: string) => {
  const urls = text.match(URL_RE) ?? []
  const title = text.replace(URL_RE, '').replace(/\s{2,}/g, ' ').trim()

  return { title: title || text, urls }
}

export const linkLabel = (url: string) => {
  const host = url.replace(/^https?:\/\//, '').split('/')[0] ?? ''
  if (/slack\.com$/.test(host)) return 'slack'
  if (/notion\.(so|com)$/.test(host)) return 'notion'
  if (/^docs\.google\.com$/.test(host)) return 'gdoc'
  if (/^drive\.google\.com$/.test(host)) return 'drive'
  if (/linear\.app$/.test(host)) return 'linear'
  if (/github\.com$/.test(host)) return 'gh'
  if (/figma\.com$/.test(host)) return 'figma'
  if (/claude\.ai$/.test(host) && /\/artifact\//.test(url)) return 'doc'

  return host.replace(/^www\./, '').split('.')[0] || 'link'
}

// The command that opens a note or a link: the noteOpener option split on spaces, with {path}
// put in (or the path added last), else the OS's own opener.
export const openerArgv = (opener: string, path: string, platform: string) => {
  const words = opener.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return platform === 'darwin' ? ['/usr/bin/open', path] : ['xdg-open', path]
  if (!words.some(w => w.includes('{path}'))) return [...words, path]

  return words.map(w => w.split('{path}').join(path))
}

// One sh word: the text in single quotes, each ' in it closed, escaped and reopened.
export const shellQuote = (text: string) => `'${text.split("'").join("'\\''")}'`
