import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Item, Resource, ResourceKind } from '../types'
import { appendNote, firstLine, newNoteId, notePathFor, openerArgv, shellQuote } from './notes'

const PANE = 'ask-todo'
const TITLE = '確認・TODO'
const BROWSER = ['/usr/bin/env', 'terminal-browser']
const REFS_SHOWN = 5

const items = atom({ plugin: 'ask-todo', key: 'items' } as const, [], {
  shape: 'items-1',
})
const resources = atom({ plugin: 'ask-todo', key: 'resources' } as const, [], {
  shape: 'resources-1',
})
const showAllRefs = atom({ plugin: 'ask-todo', key: 'showAllRefs' } as const, false)
const previewOpen = atom({ plugin: 'ask-todo', key: 'previewOpen' } as const, null as string | null)
const isAdding = atom({ plugin: 'ask-todo', key: 'isAdding' } as const, false)
const rowOpen = atom({ plugin: 'ask-todo', key: 'rowOpen' } as const, null as string | null)

const AGENT_BROWSER = ['/usr/bin/env', 'agent-browser']
const SHOT = { width: 1000, height: 640 }

const hash = (text: string) => {
  let h = 5381
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0

  return (h >>> 0).toString(36)
}

const isHtml = (path: string) => /\.html?$/i.test(path)

const MARK: Record<ResourceKind, string> = {
  artifact: '◆',
  write: '✎',
  edit: '✎',
  fetch: '↗',
  search: '⌕',
  read: '▤',
}
const KIND_LABEL: Record<ResourceKind, string> = {
  artifact: 'artifact',
  write: 'new',
  edit: 'edit',
  fetch: 'web',
  search: 'search',
  read: 'read',
}
const OUTPUTS: ResourceKind[] = ['artifact', 'write', 'edit']

const nextId = (list: Item[], prefix: 'q' | 't') => {
  const nums = list
    .filter(one => one.id.startsWith(prefix))
    .map(one => Number(one.id.slice(1)) || 0)

  return `${prefix}${Math.max(0, ...nums) + 1}`
}

const summary = (list: Item[]) => {
  const open = list.filter(one => !one.isDone)
  if (open.length === 0) return '未解決の確認・TODO はありません。'

  return open
    .map(one =>
      one.kind === 'question'
        ? `[${one.id}] 確認: ${one.text}`
        : `[${one.id}] TODO: ${one.text}${one.notePath ? ` 📝 ${one.notePath}` : one.note ? ' 📝' : ''}`,
    )
    .join('\n')
}

const shortPath = (path: string, cwd: string) => {
  const home = path.replace(/^\/Users\/[^/]+/, '~')
  if (cwd && path.startsWith(`${cwd}/`)) return path.slice(cwd.length + 1)

  return home.split('/').slice(-2).join('/')
}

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
const cells = (text: string) => [...text].reduce((n, ch) => n + cellsOf(ch), 0)

const fit = (text: string, width: number) => {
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

// A TODO's links leave its text and become short buttons at the end of its row.
const splitLinks = (text: string) => {
  const urls = text.match(URL_RE) ?? []
  const title = text.replace(URL_RE, '').replace(/\s{2,}/g, ' ').trim()

  return { title: title || text, urls }
}

// A leading 【…】 tag carries the deadline: 【12/9】, 【12/10〜12/16】, 【12/24まで】, 【期限切れ?】.
type Group = 'overdue' | 'soon' | 'week' | 'later' | 'none'
const GROUPS: { key: Group; label: string }[] = [
  { key: 'overdue', label: '期限切れ' },
  { key: 'soon', label: '今日・明日' },
  { key: 'week', label: '7日以内' },
  { key: 'later', label: 'それ以降' },
  { key: 'none', label: '期限なし' },
]
const DAY = 24 * 60 * 60 * 1000

const parseDue = (text: string, now: number) => {
  const tag = text.match(/^\s*【([^】]+)】\s*/)
  if (!tag) return { rest: text, group: 'none' as Group, due: '' }
  const inner = tag[1]!.trim()
  const rest = text.slice(tag[0].length)
  if (/期限切れ/.test(inner)) return { rest, group: 'overdue' as Group, due: '' }
  const dates = [...inner.matchAll(/(\d{1,2})\/(\d{1,2})/g)]
  const last = dates[dates.length - 1]
  if (!last) return { rest, group: 'none' as Group, due: inner }

  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  const at = new Date(today.getFullYear(), Number(last[1]) - 1, Number(last[2]))
  // A date far behind today is next year's: 【1/7】 written in December.
  if (at.getTime() < today.getTime() - 180 * DAY) at.setFullYear(at.getFullYear() + 1)
  const days = Math.round((at.getTime() - today.getTime()) / DAY)
  const group: Group = days < 0 ? 'overdue' : days <= 1 ? 'soon' : days <= 7 ? 'week' : 'later'

  return { rest, group, due: inner }
}

const linkLabel = (url: string) => {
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

const openTarget = (target: string) => {
  if (/^https?:\/\//.test(target)) return target
  if (target.startsWith('/')) return `file://${target}`

  return `https://www.google.com/search?q=${encodeURIComponent(target)}`
}

let cacheDir = ''
let queue: Promise<unknown> = Promise.resolve()
const pngCache = new Map<string, string>()

// Hub bridge (docs/protocol.md): mirror this session's items to a shared folder and take
// answers the hub drops in this session's inbox. The items stay this session's own.
const HUB_VERSION = 1
const HEARTBEAT_MS = 30_000
const POLL_MS = 2_000
const hub = {
  root: '',
  cwd: '',
  rexSession: '',
  rexBlock: '',
  label: '',
  sid: '',
  lastWrite: 0,
  polling: false,
}

// TODO notes: one md file each under <root>/notes/<sessionId>/, root as the hub's even with
// the hub off. Empty when neither $ASK_TODO_DIR nor $HOME can be read: then there are no notes.
let notesRoot = ''
let platform = ''
// noteOpener "pane": inside herdr (HERDR_ENV=1) a note opens in a TUI editor in a split beside.
let isHerdr = false
let envEditor = ''

const dirOf = (path: string) => path.slice(0, path.lastIndexOf('/'))

// The TODO's note file, made empty (or with text) the first time. Its path is fixed on the
// item then: a /clear changes the session id, and the note must stay where it was written.
async function ensureNote($: EngineInterface, item: Item, text = ''): Promise<string | undefined> {
  if (item.notePath) return item.notePath
  if (!notesRoot) return undefined
  const sid = (await $.session.id().catch(() => '')) || 'session'
  const path = notePathFor(notesRoot, sid, newNoteId(Date.now(), Math.random))
  await $.process.run(['mkdir', '-p', dirOf(path)])
  await $.fs.write(path, text)
  await setItems($, now => now.map(one => (one.id === item.id ? { ...one, notePath: path } : one)))

  return path
}

// Items from the build that kept a note as a string: write each to its file and drop the string.
async function migrateNotes($: EngineInterface) {
  if (!notesRoot) return
  for (const one of await read($, items)) {
    if (one.kind !== 'todo' || typeof one.note !== 'string') continue
    const path = one.notePath ?? (await ensureNote($, one, one.note))
    if (!path) return
    if (one.notePath) await $.fs.write(path, appendNote(await $.fs.read(path).catch(() => ''), one.note))
    await setItems($, now =>
      now.map(it => {
        if (it.id !== one.id) return it
        const { note: _, ...rest } = it

        return { ...rest, notePath: path }
      }),
    )
  }
}

// Notes are kept past their TODO and their session. One goes only when it has not changed for
// 30 days and no live session file (nor this session) points at it. Anything unread: keep all.
async function sweepNotes($: EngineInterface) {
  if (!notesRoot) return
  const dir = `${notesRoot}/notes`
  const found = await $.process.run(['find', dir, '-name', '*.md', '-mtime', '+30'])
  const old = found.stdout
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.startsWith(`${dir}/`) && line.endsWith('.md'))
  if (old.length === 0) return
  const kept = new Set((await read($, items)).map(one => one.notePath).filter(Boolean))
  const sessions = `${notesRoot}/sessions`
  const entries = await $.fs.list(sessions).catch(() => undefined)
  if (!entries) return
  // keep/ holds the notes of sessions with the hub off; it is not there until one runs.
  const keep = `${notesRoot}/keep`
  const keepEntries = await $.fs.list(keep).catch(() => [])
  const listed = [
    ...entries.map(one => ({ ...one, dir: sessions })),
    ...keepEntries.map(one => ({ ...one, dir: keep })),
  ]
  for (const one of listed) {
    if (one.kind !== 'file' || !one.name.endsWith('.json')) continue
    const parsed = JSON.parse(await $.fs.read(`${one.dir}/${one.name}`)) as { items?: Item[]; notePaths?: string[] }
    for (const it of parsed.items ?? []) if (it.notePath) kept.add(it.notePath)
    for (const path of parsed.notePaths ?? []) kept.add(path)
  }
  for (const path of old) {
    if (kept.has(path)) continue
    await $.process.run(['rm', '-f', path])
    await $.process.run(['rmdir', dirOf(path)]).catch(() => undefined)
  }
}

const baseName = (path: string) => path.replace(/\/+$/, '').split('/').pop() || path

// Code pages: a local file rendered with highlight.js (assets/highlight, BSD-3-Clause) and line
// numbers, written beside the previews and opened in terminal-browser.
const LANG: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  go: 'go', py: 'python', rs: 'rust', rb: 'ruby', lua: 'lua', swift: 'swift', kt: 'kotlin',
  java: 'java', md: 'markdown', json: 'json', yml: 'yaml', yaml: 'yaml', toml: 'ini',
  sh: 'bash', zsh: 'bash', bash: 'bash', css: 'css', scss: 'scss', sql: 'sql', xml: 'xml',
  diff: 'diff', makefile: 'makefile', dockerfile: 'dockerfile',
}
const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
let hljsAssets: { js: string; css: string } | undefined

// Splits the highlighted html into numbered lines, closing and reopening spans that run past
// a line end (block comments, template strings).
const LINES_SCRIPT = `
const code = document.querySelector('code');
if (code.className) hljs.highlightElement(code); else code.innerHTML = hljs.highlightAuto(code.textContent).value;
const stack = []; const out = [];
for (const line of code.innerHTML.split('\\n')) {
  let html = stack.join('') + line;
  for (const m of line.matchAll(/<span[^>]*>|<\\/span>/g)) m[0] === '</span>' ? stack.pop() : stack.push(m[0]);
  html += '</span>'.repeat(stack.length);
  out.push('<span class="ln" data-n="' + (out.length + 1) + '">' + (html || ' ') + '</span>');
}
code.innerHTML = out.join('');
`

async function codePage($: EngineInterface, path: string) {
  if (!cacheDir || !(await $.fs.exists(path).catch(() => false))) return undefined
  const text = await $.fs.read(path)
  if (!hljsAssets) {
    const dir = `${$.plugin.root}/assets/highlight`
    hljsAssets = { js: await $.fs.read(`${dir}/highlight.min.js`), css: await $.fs.read(`${dir}/github-dark.min.css`) }
  }
  const name = baseName(path)
  const ext = (name.includes('.') ? name.split('.').pop() : name)!.toLowerCase()
  const lang = LANG[ext]
  const page = `${cacheDir.replace(/previews$/, 'code')}/${hash(path)}.html`
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(name)}</title>
<style>${hljsAssets.css}
body{margin:0;background:#0d1117;color:#e6edf3;font:13px/1.55 ui-monospace,SFMono-Regular,Menlo,monospace}
header{position:sticky;top:0;z-index:1;padding:6px 12px;background:#161b22;color:#8b949e;border-bottom:1px solid #30363d;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;direction:rtl;text-align:left}
pre{margin:0}code.hljs,code{display:block;padding:8px 0;background:transparent}
.ln{display:block;padding-right:12px;white-space:pre}
.ln::before{content:attr(data-n);display:inline-block;width:4em;margin-right:1em;text-align:right;color:#6e7681;user-select:none}
</style></head><body><header>${escapeHtml(path)}</header>
<pre><code${lang ? ` class="language-${lang}"` : ''}>${escapeHtml(text)}</code></pre>
<script>${hljsAssets.js}</script><script>${LINES_SCRIPT}</script></body></html>`
  await $.fs.write(page, html)

  return page
}

async function refreshLabel($: EngineInterface) {
  hub.label = baseName(hub.cwd)
  if (!hub.rexSession) return
  const listed = await $.process.run(['rex', 'session', 'list', '--json']).catch(() => undefined)
  if (listed?.exitCode !== 0) return
  try {
    const parsed = JSON.parse(listed.stdout) as { sessions?: { session_id: string; label?: string }[] }
    const mine = parsed.sessions?.find(one => one.session_id === hub.rexSession)
    if (mine?.label) hub.label = mine.label
  } catch {
    // keep the folder name
  }
}

async function mirror($: EngineInterface) {
  if (!hub.root) return
  const sid = await $.session.id().catch(() => '')
  if (!sid) return
  if (hub.sid && hub.sid !== sid) {
    // A /clear goes on under a new id: the old file would be a ghost.
    await $.process.run(['rm', '-f', `${hub.root}/sessions/${hub.sid}.json`]).catch(() => undefined)
  }
  hub.sid = sid
  const list = await read($, items)
  const open = list.filter(one => !one.isDone)
  const done = list.filter(one => one.isDone).slice(-10)
  const file = `${hub.root}/sessions/${sid}.json`
  const body = JSON.stringify({
    version: HUB_VERSION,
    sessionId: sid,
    ...(hub.rexSession ? { rexSessionId: hub.rexSession } : {}),
    ...(hub.rexBlock ? { rexBlockId: hub.rexBlock } : {}),
    label: hub.label || baseName(hub.cwd),
    cwd: hub.cwd,
    updatedAt: Date.now(),
    items: [...open, ...done],
    // Every note this session holds, done TODOs past the last ten too, so no sweep takes one.
    notePaths: list.map(one => one.notePath).filter(Boolean),
  })
  await $.fs.write(`${file}.tmp`, body)
  await $.process.run(['mv', '-f', `${file}.tmp`, file])
  hub.lastWrite = Date.now()
}

// With the hub off there is no session file, so the session's notes are listed in keep/<sid>.json
// instead: another session's sweep must not take them (docs/protocol.md).
let keepSid = ''
async function keepNotes($: EngineInterface) {
  if (!notesRoot || hub.root) return
  const sid = await $.session.id().catch(() => '')
  if (!sid) return
  const dir = `${notesRoot}/keep`
  if (keepSid && keepSid !== sid) await $.process.run(['rm', '-f', `${dir}/${keepSid}.json`]).catch(() => undefined)
  keepSid = sid
  const file = `${dir}/${sid}.json`
  const notePaths = (await read($, items)).map(one => one.notePath).filter(Boolean)
  if (notePaths.length === 0) {
    await $.process.run(['rm', '-f', file])

    return
  }
  await $.process.run(['mkdir', '-p', dir])
  await $.fs.write(`${file}.tmp`, JSON.stringify({ version: HUB_VERSION, sessionId: sid, updatedAt: Date.now(), notePaths }))
  await $.process.run(['mv', '-f', `${file}.tmp`, file])
}

async function setItems($: EngineInterface, fn: (now: Item[]) => Item[]) {
  await update($, items, fn)
  await mirror($).catch(() => undefined)
  await keepNotes($).catch(() => undefined)
}

type InboxRequest = { version?: number; action?: string; itemId?: string; value?: string }

async function pollInbox($: EngineInterface) {
  if (!hub.root || hub.polling) return
  hub.polling = true
  try {
    if (!hub.sid || Date.now() - hub.lastWrite > HEARTBEAT_MS) {
      await refreshLabel($)
      await mirror($)
    }
    if (!hub.sid) return
    const dir = `${hub.root}/inbox/${hub.sid}`
    const entries = await $.fs.list(dir).catch(() => [])
    const names = entries
      .filter(one => one.kind === 'file' && one.name.endsWith('.json'))
      .map(one => one.name)
      .sort()
    for (const name of names) {
      const path = `${dir}/${name}`
      const text = await $.fs.read(path).catch(() => '')
      await $.process.run(['rm', '-f', path]).catch(() => undefined)
      let req: InboxRequest
      try {
        req = JSON.parse(text) as InboxRequest
      } catch {
        continue
      }
      if (req.version !== HUB_VERSION || !req.itemId) continue
      const item = (await read($, items)).find(one => one.id === req.itemId)
      if (!item || item.isDone) continue
      if (req.action === 'answer' && item.kind === 'question' && req.value?.trim()) {
        await answerQuestion($, item, req.value)
        void $.ui.toast(`ハブから ${item.id} に回答: ${req.value}`)
      } else if (req.action === 'done' && item.kind === 'todo') {
        await setItems($, now => now.map(one => (one.id === item.id ? { ...one, isDone: true } : one)))
        void $.ui.toast(`ハブから ${item.id} を完了`)
      }
    }
  } finally {
    hub.polling = false
  }
}

async function answerQuestion($: EngineInterface, q: Item, value: string) {
  const text = value.trim()
  if (!text) return
  await setItems($, now =>
    now.map(one => (one.id === q.id ? { ...one, isDone: true, answer: text } : one)),
  )
  // The submit waits for the session to be idle, which can outlast a press's 10s budget.
  void $.prompt.submit({
    text: `確認 ${q.id}「${q.text}」への回答: ${text}`,
    consent: '確認に回答した',
  })
}

// Captures run one at a time in a headless agent-browser session, outside any hook's budget.
function capture($: EngineInterface, target: string, source: string) {
  queue = queue
    .then(async () => {
      if (!cacheDir) return
      const png = `${cacheDir}/${hash(target)}.png`
      await $.process.run(['mkdir', '-p', cacheDir])
      await $.process.run([...AGENT_BROWSER, '--session', 'ask-todo-preview', 'set', 'viewport', String(SHOT.width), String(SHOT.height)])
      const opened = await $.process.run([...AGENT_BROWSER, '--session', 'ask-todo-preview', 'open', source])
      if (opened.exitCode !== 0) return
      const shot = await $.process.run([...AGENT_BROWSER, '--session', 'ask-todo-preview', 'screenshot', png])
      if (shot.exitCode !== 0) return
      await update($, resources, list =>
        list.map(one => (one.target === target ? { ...one, preview: png, previewAt: Date.now() } : one)),
      )
      await update($, previewOpen, () => target)
    })
    .catch(() => undefined)
}

export const register: Register = (on, options) => {
  const linkOpener = options.linkOpener === 'terminal-browser' ? 'terminal-browser' : 'browser'
  const noteOpener = typeof options.noteOpener === 'string' ? options.noteOpener : ''
  const noteEditor = typeof options.noteEditor === 'string' ? options.noteEditor.trim() : ''
  let cwd = ''
  on('session.start', async ($, e, next) => {
    cwd = e.cwd
    const home = await $.process.run(['printenv', 'HOME']).catch(() => undefined)
    if (home?.exitCode === 0 && home.stdout.trim()) cacheDir = `${home.stdout.trim()}/.cache/ask-todo/previews`
    const env = async (name: string) => {
      const got = await $.process.run(['printenv', name]).catch(() => undefined)

      return got?.exitCode === 0 ? got.stdout.trim() : ''
    }
    const root = (await env('ASK_TODO_DIR')) || (home?.exitCode === 0 ? `${home.stdout.trim()}/.cache/ask-todo` : '')
    hub.root = (await env('ASK_TODO_HUB')) === '0' ? '' : root
    notesRoot = root
    isHerdr = (await env('HERDR_ENV')) === '1'
    envEditor = await env('EDITOR')
    const uname = await $.process.run(['uname', '-s']).catch(() => undefined)
    platform = uname?.exitCode === 0 ? uname.stdout.trim().toLowerCase() : ''
    hub.cwd = e.cwd
    hub.rexSession = await env('REX_SESSION')
    hub.rexBlock = await env('REX_BLOCK')
    hub.sid = ''
    hub.lastWrite = 0
    keepSid = ''
    if (hub.root) $.clock.every(POLL_MS, () => void pollInbox($).catch(() => undefined))
    await $.command.register({
      name: 'board',
      description: '確認・TODO ペインを開く',
    })
    await $.tool.register({
      name: 'ask',
      title: '確認をペインに出す',
      isDeferred: false,
      description:
        'ユーザーにしか決められない確認ごとを、会話の横の「確認・TODO」ペインに出す。' +
        '選択肢を渡すとボタンになり、ユーザーが押すと回答が次のユーザーターンとして届く。' +
        '呼んだ後は回答を待たずに、確認に依存しない作業を続けること。' +
        '同じ確認をチャット本文や AskUserQuestion で重ねて聞かないこと。',
      inputSchema: {
        type: 'object',
        properties: {
          question: { type: 'string', description: '一文で答えられる問い' },
          choices: {
            type: 'array',
            items: { type: 'string' },
            description:
              '2〜4個の選択肢。各20文字以内の短いラベルにし、自然な順に並べる。詳しい説明は context に書く。「その他」の自由回答欄は常に付く',
          },
          context: {
            type: 'string',
            description: '判断に要る背景を1〜2行。推奨はここではなく recommended に書く',
          },
          recommended: {
            type: 'string',
            description: '推奨する選択肢のラベル（choices のどれかと同じ文字列）と、短い理由。例: 「D。1行に収まるため」',
          },
        },
        required: ['question'],
      },
    })
    await $.tool.register({
      name: 'todo',
      title: 'TODO ペインを更新',
      isDeferred: false,
      description:
        '「確認・TODO」ペインの項目を操作する。' +
        'add: ユーザーがやる必要のある作業（手動ログイン、レビュー、外部への連絡など）や、後回しにした作業を追加。' +
        'done: id の TODO を完了、または確認を取り下げる。remove: id を削除。list: 未解決の一覧を返す。' +
        'note: id の TODO のメモ（markdown ファイル。背景・進め方の手順・完了条件・下書きなど）に書き足す。' +
        'mode=replace で置き換え、空文字で中身を空にする。add でも note を同時に渡せる。' +
        'list に出るメモのパスを Read / Edit で直接読んで直してもよい。',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['add', 'done', 'remove', 'list', 'note'] },
          text: { type: 'string', description: 'add のときの内容' },
          note: {
            type: 'string',
            description: 'add / note のときのメモ（markdown）。改行可。空文字で中身を空にする',
          },
          mode: {
            type: 'string',
            enum: ['append', 'replace'],
            description: 'note のとき。append（既定）は書き足す、replace は置き換える',
          },
          id: { type: 'string', description: 'done / remove の対象 (q1, t2 など)' },
        },
        required: ['action'],
      },
    })
    await migrateNotes($).catch(() => undefined)
    void sweepNotes($).catch(() => undefined)

    return next(e)
  })

  on('session.end', async ($, e, next) => {
    if (hub.root && hub.sid) {
      await $.process.run(['rm', '-f', `${hub.root}/sessions/${hub.sid}.json`]).catch(() => undefined)
    }
    if (notesRoot && keepSid) {
      await $.process.run(['rm', '-f', `${notesRoot}/keep/${keepSid}.json`]).catch(() => undefined)
    }

    return next(e)
  })

  on('command.run', { command: 'board' }, async $ => {
    await $.ui.open({ id: PANE, title: TITLE })

    return { text: `${TITLE} ペインを開きました。` }
  })

  on('tool.call', async ($, e, next) => {
    if (e.tool.startsWith('mcp__ask-todo__')) return next(e)
    const ran = await next(e)
    if ('deny' in ran && ran.deny) return ran
    if (ran.isError) return ran

    const input = e as unknown as Record<string, unknown>
    const str = (key: string) => (typeof input[key] === 'string' ? (input[key] as string) : '')
    let found: Omit<Resource, 'at'> | undefined

    if (e.tool === 'Read' && str('file_path')) {
      found = { kind: 'read', target: str('file_path'), label: shortPath(str('file_path'), cwd) }
    } else if (e.tool === 'Write' && str('file_path')) {
      found = { kind: 'write', target: str('file_path'), label: shortPath(str('file_path'), cwd) }
    } else if ((e.tool === 'Edit' || e.tool === 'NotebookEdit') && (str('file_path') || str('notebook_path'))) {
      const path = str('file_path') || str('notebook_path')
      found = { kind: 'edit', target: path, label: shortPath(path, cwd) }
    } else if (e.tool === 'WebFetch' && str('url')) {
      found = { kind: 'fetch', target: str('url'), label: str('url').replace(/^https?:\/\//, '') }
    } else if (e.tool === 'WebSearch' && str('query')) {
      found = { kind: 'search', target: str('query'), label: `"${str('query')}"` }
    } else if (/^mcp__claude-artifacts__(publish_version|publish_files|edit_version)$/.test(e.tool)) {
      const url = JSON.stringify(ran).match(/https:\/\/claude\.ai\/[^\s"\\)]+/)?.[0]
      if (url) found = { kind: 'artifact', target: url, label: str('title') || url.replace(/^https:\/\//, '') }
    }

    let source: string | undefined
    if (found && (found.kind === 'write' || found.kind === 'edit') && isHtml(found.target)) {
      source = `file://${found.target}`
    } else if (found?.kind === 'artifact') {
      const files = Array.isArray(input.files) ? (input.files as { as?: string; path?: string }[]) : []
      const index = files.find(f => f.as === 'index.html')?.path
      if (index) {
        source = `file://${index}`
      } else if (str('content') && cacheDir) {
        const html = `${cacheDir}/${hash(found.target)}.html`
        await $.process.run(['mkdir', '-p', cacheDir])
        await $.fs.write(html, str('content'))
        source = `file://${html}`
      }
    }

    if (found) {
      const entry: Resource = { ...found, at: Date.now(), ...(source ? { source } : {}) }
      await update($, resources, list => {
        const prev = list.find(one => one.target === entry.target)
        const kind =
          prev && OUTPUTS.includes(prev.kind) && !OUTPUTS.includes(entry.kind) ? prev.kind : entry.kind
        const label = prev?.kind === 'artifact' && entry.kind === 'artifact' && !str('title') ? prev.label : entry.label

        const keep = prev?.preview ? { preview: prev.preview, previewAt: prev.previewAt } : {}
        const src = entry.source ?? prev?.source

        return [
          ...list.filter(one => one.target !== entry.target),
          { ...keep, ...entry, kind, label, ...(src ? { source: src } : {}) },
        ].slice(-200)
      })
      if (source) capture($, entry.target, source)
    }

    return ran
  })

  on('tool.call', { tool: 'mcp__ask-todo__ask' }, async ($, e) => {
    const input = e as unknown as { question?: string; choices?: string[]; context?: string; recommended?: string }
    if (!input.question) return { deny: 'question が必要です' }
    let id = ''
    await setItems($, list => {
      id = nextId(list, 'q')

      return [
        ...list,
        {
          id,
          kind: 'question' as const,
          text: input.question!,
          context: input.context,
          recommended: input.recommended,
          choices: (input.choices ?? []).slice(0, 4),
          isDone: false,
          createdAt: Date.now(),
        },
      ]
    })
    void $.ui.open({ id: PANE, title: TITLE })
    void $.ui.toast(`確認が1件あります: ${input.question}`)

    return {
      result: `ペインに確認 ${id} を出しました。回答はユーザーのボタン操作で次のターンに届きます。待たずに作業を続けてください。`,
    }
  })

  on('tool.call', { tool: 'mcp__ask-todo__todo' }, async ($, e) => {
    const input = e as unknown as { action?: string; text?: string; id?: string; note?: string; mode?: string }
    await migrateNotes($).catch(() => undefined)
    const list = await read($, items)
    if (input.action === 'add') {
      if (!input.text) return { deny: 'add には text が必要です' }
      const id = nextId(list, 't')
      const item: Item = { id, kind: 'todo', text: input.text, isDone: false, createdAt: Date.now() }
      await setItems($, now => [...now, item])
      const note = input.note?.trim()
      const path = note ? await ensureNote($, item, note).catch(() => undefined) : undefined
      void $.ui.open({ id: PANE, title: TITLE })
      const lost = note && !path ? '（メモの置き場がないため、メモは保存していません）' : ''

      return { result: `TODO ${id} を追加しました。${lost}\n${summary(await read($, items))}` }
    }
    if (input.action === 'note') {
      const item = list.find(one => one.id === input.id && one.kind === 'todo')
      if (!item) return { deny: `TODO ${input.id} は見つかりません。\n${summary(list)}` }
      if (!notesRoot && !item.notePath) {
        return { deny: 'メモの置き場がありません（$ASK_TODO_DIR も $HOME も読めませんでした）。' }
      }
      const path = await ensureNote($, item)
      if (!path) return { deny: 'メモの置き場がありません（$ASK_TODO_DIR も $HOME も読めませんでした）。' }
      const add = input.note ?? ''
      if (add && !add.trim() && input.mode !== 'replace') {
        return { result: `${input.id} のメモ（${path}）に書き足すものがありません。` }
      }
      let text = add
      if (add && input.mode !== 'replace') {
        // Read the file again first: the person may have just edited it.
        const current = await $.fs.read(path).catch(() => undefined)
        if (current === undefined && (await $.fs.exists(path).catch(() => true))) {
          return { deny: `メモ ${path} が読めません。上書きしないよう、書き足しをやめました。` }
        }
        text = appendNote(current ?? '', add)
      }
      await $.fs.write(path, text)
      const did = !add ? '空にしました' : input.mode === 'replace' ? '置き換えました' : '書き足しました'

      return { result: `${input.id} のメモ（${path}）を${did}。` }
    }
    if (input.action === 'done' || input.action === 'remove') {
      if (!list.some(one => one.id === input.id)) {
        return { deny: `id ${input.id} は見つかりません。\n${summary(list)}` }
      }
      await setItems($, now =>
        input.action === 'remove'
          ? now.filter(one => one.id !== input.id)
          : now.map(one => (one.id === input.id ? { ...one, isDone: true } : one)),
      )

      return { result: `${input.id} を${input.action === 'remove' ? '削除' : '完了'}しました。\n${summary(await read($, items))}` }
    }

    return { result: summary(list) }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const list = await read($, items)
    const refsAll = await read($, resources)
    const q = list.find(one => one.kind === 'question' && !one.isDone)
    const openAsks = list.filter(one => one.kind === 'question' && !one.isDone).length
    const todos = list.filter(one => one.kind === 'todo')
    const openTodos = todos.filter(t => !t.isDone).length
    if (!q && openTodos === 0) return next(e)

    const { Box, Text, Button } = $.ui.resolve(e)
    const cols = Math.max(20, e.props.bodyColumns)
    const made = refsAll.filter(r => OUTPUTS.includes(r.kind)).length
    const seen = refsAll.length - made
    const board = (
      <Button
        key="band-board"
        plain
        dimColor
        label="board"
        onPress={() => $.ui.open({ id: PANE, title: TITLE })}
      />
    )
    const counts = (
      <Text dimColor>
        {`ASK ${openAsks} · TODO ${todos.length - openTodos}/${todos.length} · MADE ${made} · SEEN ${seen}  `}
      </Text>
    )

    if (!q) {
      return (
        <Box flexDirection="row">
          <Text color="blue">┃ </Text>
          {counts}
          {board}
        </Box>
      )
    }

    const choices = (q.choices ?? []).slice(0, 4)

    return (
      <Box flexDirection="column">
        <Text wrap="truncate-end">
          <Text color="yellow">┃ ASK </Text>
          <Text color="yellow" bold>{q.id} </Text>
          <Text bold>{fit(q.text, cols - 12)}</Text>
          {openAsks > 1 && <Text dimColor>{`  +${openAsks - 1}`}</Text>}
        </Text>
        <Box flexDirection="row" flexWrap="wrap" columnGap={2}>
          <Text color="yellow">┃</Text>
          {choices.map((c, i) => (
            <Button
              key={`band-c${i}`}
              label={`${i + 1} ${fit(c, 24)}`}
              hotkey={String(i + 1)}
              onPress={() => answerQuestion($, q, c)}
            />
          ))}
          {q.recommended && <Text color="green">{`rec ${fit(q.recommended, 20)}`}</Text>}
          {board}
        </Box>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Input, Progress, Image } = $.ui.resolve(e)
    const list = await read($, items)
    const refsAll = await read($, resources)
    const isAllRefs = await read($, showAllRefs)
    const adding = await read($, isAdding)
    const openRow = await read($, rowOpen)
    const width = Math.max(20, (e.props.bodyColumns ?? 48) - 14)
    // A TODO row spans the pane less its paddingX, kept one short so it never wraps.
    const rowCells = Math.max(20, (e.props.bodyColumns ?? 48) - 3)

    const questions = list.filter(one => one.kind === 'question' && !one.isDone)
    const todos = list.filter(one => one.kind === 'todo')
    const todoOrder = [...todos.filter(t => !t.isDone), ...todos.filter(t => t.isDone)]
    const doneCount = todos.filter(t => t.isDone).length
    const answered = list.filter(one => one.kind === 'question' && one.isDone).slice(-3)
    const outputs = refsAll.filter(r => OUTPUTS.includes(r.kind)).reverse()
    const refs = refsAll.filter(r => !OUTPUTS.includes(r.kind)).reverse()
    const refsShown = isAllRefs ? refs : refs.slice(0, REFS_SHOWN)

    const answer = (q: Item, value: string) => answerQuestion($, q, value)

    const toggle = (t: Item) =>
      setItems($, now =>
        now.map(one => (one.id === t.id ? { ...one, isDone: !one.isDone } : one)),
      )

    // ui.press has a 10s budget and terminal-browser can take longer, so the press returns at once.
    const open = (r: Resource) => {
      if (r.target.startsWith('/') && !isHtml(r.target)) {
        // A local file that is not html is code to read: a highlighted page of it, so the
        // browser's own tools (send to agent) still work on it.
        void codePage($, r.target)
          .then(page => (page ? browse(`file://${page}`, r.target) : $.ui.toast(`ファイルがありません: ${r.target}`)))
          .catch(() => $.ui.toast(`開けませんでした: ${r.target}`))

        return
      }
      browse(openTarget(r.target), r.target)
    }

    const browse = (url: string, target: string) => {
      const r = { target }
      void $.process
        .run([...BROWSER, 'new-tab', url])
        .then(({ exitCode, stdout, stderr }) => {
          if (exitCode === 0) return undefined
          const key = `${stdout}\n${stderr}`.match(/^\s+(\d+-\d+)\s/m)?.[1]

          return key
            ? $.process.run([...BROWSER, 'new-tab', '--browser', key, url])
            : $.process.run([...BROWSER, 'open', url, '--split', 'right'])
        })
        .then(result => {
          if (result && result.exitCode !== 0) void $.ui.toast(`terminal-browser で開けませんでした: ${r.target}`)
        })
        .catch(() => $.ui.toast(`terminal-browser で開けませんでした: ${r.target}`))
    }

    const now = Date.now()
    const todoRows = todoOrder.map(t => {
      const { rest, group, due } = parseDue(t.text, now)
      const { title, urls } = splitLinks(rest)

      return { t, group, due, title, urls }
    })
    const DUE_COLOR: Record<Group, string | undefined> = {
      overdue: 'red',
      soon: 'yellow',
      week: undefined,
      later: undefined,
      none: undefined,
    }

    // By default a TODO's links go to macOS open, so the person's signed-in browser (Slack, Notion, Google) has them;
    // the linkOpener option sends them to terminal-browser instead.
    const openInBrowser = (url: string) => {
      void $.process
        .run(['/usr/bin/open', url])
        .then(result => {
          if (result.exitCode !== 0) void $.ui.toast(`開けませんでした: ${url}`)
        })
        .catch(() => $.ui.toast(`開けませんでした: ${url}`))
    }

    const openLink = (url: string) => (linkOpener === 'terminal-browser' ? browse(url, url) : openInBrowser(url))

    // A note opens in the person's editor (the noteOpener option), else the OS's own opener.
    // "pane": a herdr split to the right runs the editor and closes when the editor exits.
    const openInPane = async (path: string) => {
      if (!isHerdr) return false
      const split = await $.process
        .run(['herdr', 'pane', 'split', '--current', '--direction', 'right', '--focus'])
        .catch(() => undefined)
      if (split?.exitCode !== 0) return false
      let pane = ''
      try {
        pane = String((JSON.parse(split.stdout) as { result?: { pane?: { pane_id?: string } } }).result?.pane?.pane_id ?? '')
      } catch {
        return false
      }
      if (!pane) return false
      const editor = noteEditor || envEditor || 'nano'
      const ran = await $.process
        .run(['herdr', 'pane', 'run', pane, `${editor} ${shellQuote(path)}; exit`])
        .catch(() => undefined)

      return ran?.exitCode === 0
    }
    const isPane = noteOpener.trim() === 'pane'
    const openNoteFile = async (path: string) => {
      if (isPane && (await openInPane(path))) return
      await $.process
        .run(openerArgv(isPane ? '' : noteOpener, path, platform))
        .then(result => {
          if (result.exitCode !== 0) void $.ui.toast(`開けませんでした: ${path}`)
        })
        .catch(() => $.ui.toast(`開けませんでした: ${path}`))
    }
    const addNote = (t: Item) => {
      // An earlier build's note string may still sit on the item (a mid-session update): move it first.
      void migrateNotes($)
        .catch(() => undefined)
        .then(() => read($, items))
        .then(now => ensureNote($, now.find(one => one.id === t.id) ?? t))
        .then(path => (path ? openNoteFile(path) : $.ui.toast('メモの置き場がありません')))
        .catch(() => $.ui.toast('メモを作れませんでした'))
    }

    // Only a note's first line is drawn, read afresh each draw so the person's edits show.
    const previews = new Map<string, string>()
    for (const r of todoRows) {
      if (!r.t.notePath) continue
      const text = await $.fs.read(r.t.notePath).catch(() => undefined)
      const line = typeof text === 'string' ? firstLine(text) : ''
      if (line) previews.set(r.t.id, line)
    }

    const todoRow = (r: (typeof todoRows)[number]) => {
      const { t, title, urls, due, group } = r
      const links = urls.map(u => ({ url: u, label: `↗${linkLabel(u)}` }))
      const box = t.isDone ? '[x]' : '[ ]'
      const id = ` ${t.id.padEnd(3)} `
      const isOpen = openRow === t.id
      const expand = () => update($, rowOpen, cur => (cur === t.id ? null : t.id))
      const noteButton = t.notePath ? ' 開く' : notesRoot ? ' ＋メモ' : ''
      const preview = previews.get(t.id)
      const tail =
        links.reduce((n, l) => n + cells(l.label) + 1, 0) +
        (due ? cells(due) + 2 : 0) +
        cells(noteButton)
      const room = Math.max(8, rowCells - cells(box) - cells(id) - tail)
      const label = `${box}${id}${fit(title, room)}`

      return (
        <Box key={`${t.id}-wrap`} flexDirection="column">
          <Box key={t.id} flexDirection="row" justifyContent="space-between">
            {/* Only the checkbox completes a TODO; the title opens its details, so a look never marks it done. */}
            <Box flexDirection="row">
              <Button key={`${t.id}-check`} plain dimColor={t.isDone} label={box} onPress={() => toggle(t)} />
              <Button
                key={`${t.id}-title`}
                plain
                dimColor={t.isDone}
                label={label.slice(box.length)}
                onPress={expand}
              />
            </Box>
            <Box flexDirection="row">
              {links.map((l, i) => (
                <Button
                  key={`${t.id}-l${i}`}
                  plain
                  dimColor
                  label={` ${l.label}`}
                  onPress={() => openLink(l.url)}
                />
              ))}
              {due && !t.isDone && (
                <Text color={DUE_COLOR[group]} dimColor={!DUE_COLOR[group]}>{`  ${due}`}</Text>
              )}
              {t.notePath ? (
                <Button key={`${t.id}-open`} plain label={noteButton} onPress={() => void openNoteFile(t.notePath!)} />
              ) : (
                noteButton && (
                  <Button key={`${t.id}-addnote`} plain dimColor label={noteButton} onPress={() => addNote(t)} />
                )
              )}
            </Box>
          </Box>
          {preview && (
            <Text key={`${t.id}-preview`} dimColor>
              {`${' '.repeat(cells(box) + cells(id))}${fit(preview, Math.max(8, rowCells - cells(box) - cells(id)))}`}
            </Text>
          )}
          {isOpen && (
            <Box key={`${t.id}-details`} flexDirection="column" marginLeft={4} marginBottom={1}>
              <Text key={`${t.id}-full`}>{title}</Text>
              {urls.map((u, i) => (
                <Button key={`${t.id}-x${i}`} plain dimColor label={`↗ ${fit(u, rowCells - 6)}`} onPress={() => openLink(u)} />
              ))}
            </Box>
          )}
        </Box>
      )
    }

    const heading = (color: string, text: string) => (
      <Text>
        <Text color={color}>┃ </Text>
        <Text bold>{text}</Text>
      </Text>
    )

    const opened = await read($, previewOpen)
    const shown = outputs.find(r => r.target === opened && r.preview)
    let shownPng: string | undefined
    if (shown?.preview) {
      const cacheKey = `${shown.preview}@${shown.previewAt ?? 0}`
      shownPng = pngCache.get(cacheKey)
      if (!shownPng) {
        const file = await $.fs.read(shown.preview, { as: 'bytes' }).catch(() => undefined)
        if (file?.base64 && file.base64.startsWith('iVBORw0KGgoAAAANSUhEUg')) {
          shownPng = file.base64
          pngCache.set(cacheKey, file.base64)
        }
      }
    }
    const imgColumns = Math.max(20, Math.min((e.props.bodyColumns ?? 48) - 4, 72))
    const imgRows = Math.max(6, Math.round((imgColumns * SHOT.height) / SHOT.width / 2.1))

    const resourceRow = (r: Resource) => (
      <Box key={`r-${r.target}`} flexDirection="column">
        <Box flexDirection="row" justifyContent="space-between">
          <Box flexDirection="row">
            {r.preview || r.source ? (
              <Button
                key={`pv-${r.target}`}
                plain
                dimColor
                label={shown?.target === r.target ? '▾' : '▸'}
                onPress={() =>
                  r.preview
                    ? update($, previewOpen, v => (v === r.target ? null : r.target))
                    : r.source && capture($, r.target, r.source)
                }
              />
            ) : (
              <Text> </Text>
            )}
            <Button
              key={`open-${r.target}`}
              plain
              label={` ${MARK[r.kind]} ${fit(r.label, width - 2)}`}
              onPress={() => open(r)}
            />
          </Box>
          <Text dimColor> {KIND_LABEL[r.kind]}</Text>
        </Box>
        {shown?.target === r.target && shownPng && (
          <Box flexDirection="column" marginLeft={2} marginY={1}>
            <Image
              key={`img-${r.target}`}
              source={{ png: shownPng }}
              columns={imgColumns}
              rows={imgRows}
              alt={`${r.label} のプレビュー`}
            />
            <Button
              key={`re-${r.target}`}
              plain
              dimColor
              label="↻ 撮り直す"
              onPress={() => r.source && capture($, r.target, r.source)}
            />
          </Box>
        )}
      </Box>
    )

    return (
      <Box flexDirection="column" gap={1} paddingX={1}>
        <Box flexDirection="column">
          {heading('yellow', `ASK ${questions.length}`)}
          {questions.length === 0 && <Text dimColor>  待っている確認はありません。</Text>}
          {questions.map(q => (
            <Box
              key={q.id}
              flexDirection="column"
              borderStyle="round"
              borderColor="yellow"
              paddingX={1}
              marginTop={1}
            >
              <Text>
                <Text color="yellow" bold>{q.id} </Text>
                <Text bold>{q.text}</Text>
              </Text>
              {q.context && <Text dimColor>{q.context}</Text>}
              {(q.choices ?? []).length > 0 && (
                <Box flexDirection="column" marginTop={1}>
                  {(q.choices ?? []).map((c, i) => (
                    <Button
                      key={`${q.id}-c${i}`}
                      plain
                      label={`${q.id === questions[0]?.id ? `${i + 1}` : '·'}  ${c}`}
                      onPress={() => answer(q, c)}
                    />
                  ))}
                </Box>
              )}
              {q.recommended && (
                <Text>
                  <Text color="green">推奨 </Text>
                  <Text>{q.recommended}</Text>
                </Text>
              )}
              <Box marginTop={1}>
                <Input
                  key={`${q.id}-free`}
                  label="その他"
                  placeholder="ここに入力して Enter"
                  submitLabel="送信"
                  onSubmit={value => answer(q, value)}
                />
              </Box>
              {q.id === questions[0]?.id && (q.choices ?? []).length > 0 && (
                <Text dimColor>入力欄が空なら、数字キーで入力欄の上の帯から回答できます</Text>
              )}
            </Box>
          ))}
        </Box>

        <Box flexDirection="column">
          <Box flexDirection="row" justifyContent="space-between">
            {heading('blue', 'TODO')}
            <Box flexDirection="row" columnGap={2}>
              <Button
                key="todo-add-toggle"
                plain
                label={adding ? '× 閉じる' : '＋ 追加'}
                onPress={() => update($, isAdding, v => !v)}
              />
              {doneCount > 0 && (
                <Button
                  key="todo-clear"
                  plain
                  dimColor
                  label="完了を消す"
                  onPress={() => setItems($, now => now.filter(one => !(one.kind === 'todo' && one.isDone)))}
                />
              )}
            </Box>
          </Box>
          {adding && (
            <Input
              key="todo-add"
              placeholder="【12/20】のように先頭に期限を書けます"
              submitLabel="追加"
              onSubmit={value =>
                value.trim() &&
                setItems($, now => [
                  ...now,
                  { id: nextId(now, 't'), kind: 'todo' as const, text: value.trim(), isDone: false },
                ])
              }
            />
          )}
          {todos.length > 0 && (
            <Progress
              label="完了"
              value={doneCount}
              max={todos.length}
              valueText={`${doneCount}/${todos.length}`}
              color="blue"
            />
          )}
          {todos.length === 0 && <Text dimColor>  TODO はありません。</Text>}
          {[
            ...GROUPS.map(g => ({ ...g, rows: todoRows.filter(r => !r.t.isDone && r.group === g.key) })),
            { key: 'done', label: '完了', rows: todoRows.filter(r => r.t.isDone) },
          ]
            .filter(g => g.rows.length > 0)
            .map(g => (
              <Box key={`g-${g.key}`} flexDirection="column" marginTop={1}>
                <Text>
                  <Text dimColor>{g.label}</Text>
                  <Text dimColor>{`  ${g.rows.length}`}</Text>
                </Text>
                {g.rows.map(todoRow)}
              </Box>
            ))}
        </Box>

        <Box flexDirection="column">
          {heading('green', `MADE ${outputs.length}`)}
          {outputs.length === 0 && <Text dimColor>  まだありません。</Text>}
          {outputs.map(resourceRow)}
        </Box>

        <Box flexDirection="column">
          {heading('gray', `SEEN ${refs.length}`)}
          {refs.length === 0 && <Text dimColor>  まだありません。</Text>}
          {refsShown.map(resourceRow)}
          {refs.length > REFS_SHOWN && (
            <Button
              key="refs-toggle"
              plain
              dimColor
              label={isAllRefs ? '直近だけ表示' : `すべて表示 (+${refs.length - REFS_SHOWN})`}
              onPress={() => update($, showAllRefs, v => !v)}
            />
          )}
        </Box>

        {answered.length > 0 && (
          <Box flexDirection="column">
            {heading('gray', 'DONE')}
            {answered.map(q => (
              <Text dimColor key={q.id}>
                {'  '}
                {q.id}  {fit(q.text, width - 10)} → {q.answer ?? '取り下げ'}
              </Text>
            ))}
          </Box>
        )}
      </Box>
    )
  })
}
