import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import type { Item, Row } from '../types'
import {
  board,
  cells,
  fit,
  inboxRequest,
  linkLabel,
  openerArgv,
  parseSession,
  shellQuote,
  splitLinks,
} from './view'
import type { Request, SessionFile } from './view'

// Every Claude Code session's open questions and TODOs in one pane, through the files of
// docs/protocol.md: sessions/*.json read, inbox/<sid>/ written. The items stay their sessions'.
const PANE = 'orchestrator'
const TITLE = '全セッション'
const POLL_MS = 2_000
const RESEND_MS = 30_000

const rows = atom({ plugin: 'orchestrator', key: 'rows' } as const, [], { shape: 'rows-1' })
const sent = atom({ plugin: 'orchestrator', key: 'sent' } as const, {}, { shape: 'sent-1' })

let root = ''
let platform = ''
let isHerdr = false
let envEditor = ''
let timer: Timer | undefined
let isReading = false

const sentKey = (sid: string, id: string) => `${sid}/${id}`

async function refresh($: EngineInterface) {
  if (!root) return
  const dir = `${root}/sessions`
  const entries = await $.fs.list(dir).catch(() => [])
  const found: SessionFile[] = []
  for (const one of entries) {
    if (one.kind !== 'file' || !one.name.endsWith('.json')) continue
    const text = await $.fs.read(`${dir}/${one.name}`).catch(() => '')
    const parsed = parseSession(text)
    if (parsed) found.push(parsed)
  }
  const now = await $.clock.now()
  const own = await $.session.id().catch(() => '')
  const next = board(found, now, own)
  const open = new Set(next.flatMap(r => [...r.questions, ...r.todos].map(it => sentKey(r.sid, it.id))))
  await update($, rows, () => next)
  // A sent request leaves once its item does, or after 30 s with no answer, to be pressed again.
  await update($, sent, cur =>
    Object.fromEntries(Object.entries(cur).filter(([key, at]) => open.has(key) && now - at < RESEND_MS)),
  )
}

async function tick($: EngineInterface) {
  if (isReading) return
  isReading = true
  try {
    const isUp = (await $.ui.panes()).some(p => p.id === PANE)
    if (!isUp) {
      stop()

      return
    }
    await refresh($)
  } finally {
    isReading = false
  }
}

const start = ($: EngineInterface) => {
  if (timer) return
  timer = $.clock.every(POLL_MS, () => void tick($).catch(() => undefined))
}

const stop = () => {
  timer?.cancel()
  timer = undefined
}

async function send($: EngineInterface, sid: string, req: Request) {
  if (!root) return
  const at = await $.clock.now()
  const dir = `${root}/inbox/${sid}`
  const name = `${at}-${Math.floor(Math.random() * 36 ** 4).toString(36).padStart(4, '0')}`
  await $.process.run(['mkdir', '-p', dir])
  await $.fs.write(`${dir}/${name}.tmp`, JSON.stringify(inboxRequest(req, at)))
  const moved = await $.process.run(['mv', '-f', `${dir}/${name}.tmp`, `${dir}/${name}.json`])
  if (moved.exitCode !== 0) {
    void $.ui.toast('送れませんでした')

    return
  }
  await update($, sent, cur => ({ ...cur, [sentKey(sid, req.itemId)]: at }))
}

export const register: Register = (on, options) => {
  const noteOpener = typeof options.noteOpener === 'string' ? options.noteOpener : ''
  const noteEditor = typeof options.noteEditor === 'string' ? options.noteEditor.trim() : ''

  on('session.start', async ($, e, next) => {
    const home = await $.env.get('HOME')
    root = (await $.env.get('ASK_TODO_DIR')) || (home ? `${home}/.cache/ask-todo` : '')
    isHerdr = (await $.env.get('HERDR_ENV')) === '1'
    envEditor = (await $.env.get('EDITOR')) ?? ''
    const uname = await $.process.run(['uname', '-s']).catch(() => undefined)
    platform = uname?.exitCode === 0 ? uname.stdout.trim().toLowerCase() : ''
    await $.command.register({ name: 'orchestrator', description: '全セッションの確認・TODO をペインに出す' })
    // A reload keeps the pane up but not the timer.
    stop()
    if ((await $.ui.panes().catch(() => [])).some(p => p.id === PANE)) start($)

    return next(e)
  })

  on('session.end', async (_$, e, next) => {
    stop()

    return next(e)
  })

  on('command.run', { command: 'orchestrator' }, async $ => {
    await $.ui.open({ id: PANE, title: TITLE })
    await refresh($).catch(() => undefined)
    start($)

    return { text: `${TITLE} ペインを開きました。` }
  })

  on('ui.close', async ($, e, next) => {
    if (e.id === PANE) stop()

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const list = await read($, rows)
    const isSent = await read($, sent)
    const width = Math.max(20, (e.props.bodyColumns ?? 48) - 3)

    const run = (argv: string[], fail: string) =>
      void $.process
        .run(argv)
        .then(result => {
          if (result.exitCode !== 0) void $.ui.toast(fail)
        })
        .catch(() => $.ui.toast(fail))

    const move = (pane: string) => run(['herdr', 'agent', 'focus', pane], `移動できませんでした: ${pane}`)
    const openLink = (url: string) => run(openerArgv('', url, platform), `開けませんでした: ${url}`)

    // As ask-todo's noteOpener: "pane" is a herdr split to the right running the editor.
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
      const ran = await $.process.run(['herdr', 'pane', 'run', pane, `${editor} ${shellQuote(path)}; exit`]).catch(() => undefined)

      return ran?.exitCode === 0
    }
    const isPane = noteOpener.trim() === 'pane'
    const openNote = (path: string) =>
      void (async () => {
        if (isPane && (await openInPane(path))) return
        run(openerArgv(isPane ? '' : noteOpener, path, platform), `開けませんでした: ${path}`)
      })()

    if (list.length === 0) {
      return (
        <Box flexDirection="column" paddingX={1}>
          <Text dimColor>待っているものはありません</Text>
        </Box>
      )
    }

    const question = (r: Row, q: Item) => {
      const key = `${r.sid}-${q.id}`
      const wasSent = sentKey(r.sid, q.id) in isSent

      return (
        <Box key={key} flexDirection="column">
          <Text wrap="truncate-end">
            <Text color="yellow">? </Text>
            <Text dimColor={wasSent}>{fit(q.text, width - 2)}</Text>
          </Text>
          <Box flexDirection="row" flexWrap="wrap" columnGap={2} marginLeft={2}>
            {wasSent ? (
              <Text dimColor>送信済み</Text>
            ) : (
              (q.choices ?? []).slice(0, 4).map((c, i) => (
                <Button
                  key={`${key}-c${i}`}
                  label={`${i + 1} ${fit(c, 24)}`}
                  onPress={() => send($, r.sid, { action: 'answer', itemId: q.id, value: c })}
                />
              ))
            )}
            {!wasSent && q.recommended && <Text color="green">{`推奨 ${fit(q.recommended.split(/[。.]/)[0] ?? '', 20)}`}</Text>}
          </Box>
        </Box>
      )
    }

    const todo = (r: Row, t: Item) => {
      const key = `${r.sid}-${t.id}`
      const wasSent = sentKey(r.sid, t.id) in isSent
      const { title, urls } = splitLinks(t.text)
      const links = urls.map(u => ({ url: u, label: ` ↗${linkLabel(u)}` }))
      const tail =
        links.reduce((n, l) => n + cells(l.label), 0) + (t.notePath ? cells(' 開く') : 0) + cells(wasSent ? ' 送信済み' : ' 完了')

      return (
        <Box key={key} flexDirection="row" justifyContent="space-between">
          <Text dimColor={wasSent}>{`・${fit(title, Math.max(8, width - 2 - tail))}`}</Text>
          <Box flexDirection="row">
            {links.map((l, i) => (
              <Button key={`${key}-l${i}`} plain dimColor label={l.label} onPress={() => openLink(l.url)} />
            ))}
            {t.notePath && <Button key={`${key}-note`} plain label=" 開く" onPress={() => openNote(t.notePath!)} />}
            {wasSent ? (
              <Text dimColor> 送信済み</Text>
            ) : (
              <Button key={`${key}-done`} plain label=" 完了" onPress={() => send($, r.sid, { action: 'done', itemId: t.id })} />
            )}
          </Box>
        </Box>
      )
    }

    return (
      <Box flexDirection="column" gap={1} paddingX={1}>
        {list.map(r => (
          <Box key={`s-${r.sid}`} flexDirection="column">
            <Box flexDirection="row" justifyContent="space-between">
              <Text wrap="truncate-end">
                <Text color={r.questions.length > 0 ? 'yellow' : 'blue'}>┃ </Text>
                <Text bold>{fit(r.label, 24)}</Text>
                <Text dimColor>{`  確認 ${r.questions.length} · TODO ${r.todos.length}`}</Text>
                {r.isOwn && <Text dimColor>  (このセッション)</Text>}
              </Text>
              {isHerdr && r.herdrPaneId && !r.isOwn && (
                <Button key={`${r.sid}-move`} plain dimColor label="移動" onPress={() => move(r.herdrPaneId!)} />
              )}
            </Box>
            {r.questions.map(q => question(r, q))}
            {r.todos.map(t => todo(r, t))}
          </Box>
        ))}
      </Box>
    )
  })
}
