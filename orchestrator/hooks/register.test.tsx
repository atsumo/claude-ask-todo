import { expect, mock, test } from 'claude-code/testing'

const ROOT = '/h/.cache/ask-todo'
const NOW = 10_000_000

const PANE = {
  plugin: 'orchestrator',
  component: 'Pane',
  requestId: 'orchestrator',
  props: {
    title: '全セッション',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const ok = (stdout = '') => ({ exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false })

// The engine beneath the plugin: files in memory, panes it keeps open, processes it records.
const setup = (on: any, env: Record<string, string> = {}) => {
  const files = new Map<string, string>()
  const runs: string[][] = []
  const toasts: string[] = []
  const lists: string[] = []
  let panes: string[] = []
  const exitOf: Record<string, number> = {}

  mock.env(on, { HOME: '/h', ...env })
  const clock = mock.clock(on, { now: NOW })
  on('command.register', () => ({ value: { command: 'orchestrator' } }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'own' }))
  on('ui.open', (_: unknown, e: { id: string }) => {
    if (!panes.includes(e.id)) panes.push(e.id)

    return { value: { isPlaced: true } }
  })
  on('ui.panes', () => ({
    value: panes.map(id => ({ id, title: id, isShown: true, isFocused: false, isPlaced: true })),
  }))
  on('ui.toast', (_: unknown, e: { text: string }) => {
    toasts.push(e.text)

    return { value: undefined }
  })
  on('fs.write', (_: unknown, e: { path: string; text: string }) => {
    files.set(e.path, e.text)

    return { value: undefined }
  })
  on('fs.read', (_: unknown, e: { path: string }) =>
    files.has(e.path) ? { value: files.get(e.path) } : { error: 'missing' },
  )
  on('fs.list', (_: unknown, e: { path: string }) => {
    lists.push(e.path)

    return {
      value: [...files.keys()]
        .filter(p => p.startsWith(`${e.path}/`) && !p.slice(e.path.length + 1).includes('/'))
        .map(p => ({ name: p.slice(e.path.length + 1), kind: 'file' })),
    }
  })
  on('process.run', (_: unknown, e: { argv: string[] }) => {
    const [cmd, ...args] = e.argv
    runs.push([...e.argv])
    if (cmd === 'mv') {
      const [src, dst] = args.filter(a => !a.startsWith('-'))
      files.set(dst!, files.get(src!) ?? '')
      files.delete(src!)
    }
    if (cmd === 'uname') return { value: ok('Darwin\n') }

    return { value: { ...ok(), exitCode: exitOf[cmd!] ?? 0 } }
  })
  const session = (sid: string, over: Record<string, unknown>) =>
    files.set(`${ROOT}/sessions/${sid}.json`, JSON.stringify({ version: 1, sessionId: sid, cwd: `/w/${sid}`, updatedAt: NOW - 1_000, items: [], ...over }))
  const inbox = (sid: string) =>
    [...files.keys()].filter(p => p.startsWith(`${ROOT}/inbox/${sid}/`)).map(p => ({ path: p, body: JSON.parse(files.get(p)!) }))

  return { files, runs, toasts, lists, clock, session, inbox, exitOf, close: () => (panes = []) }
}

const twoSessions = (session: (sid: string, over: Record<string, unknown>) => void) => {
  session('aaa', {
    label: 'proj-a',
    herdrPaneId: 'w1:p2',
    items: [
      { id: 'q1', kind: 'question', text: 'DB は Postgres？', choices: ['はい', 'いいえ'], recommended: 'はい。慣れている', isDone: false },
      { id: 'q2', kind: 'question', text: '答えた確認', isDone: true, answer: 'A' },
      { id: 't1', kind: 'todo', text: 'PR を見る https://github.com/o/r/pull/1', notePath: '/n/1.md', isDone: false },
      { id: 't2', kind: 'todo', text: '済んだ TODO', isDone: true },
    ],
  })
  session('own', { items: [{ id: 't1', kind: 'todo', text: 'gcloud にログイン', isDone: false }] })
  session('gone', { updatedAt: NOW - 200_000, items: [{ id: 't1', kind: 'todo', text: '古いセッション', isDone: false }] })
  session('none', { items: [{ id: 't1', kind: 'todo', text: '全部済み', isDone: true }] })
}

const open = async ($: any) => {
  await $.session.start({ cwd: '/w/own', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'orchestrator', args: '' } as any)
}

for (const surface of ['terminal', 'desktop'] as const) {
  test(`open questions and TODOs of live sessions are listed under a heading each (${surface})`, async ($, on) => {
    const { session } = setup(on)
    twoSessions(session)
    await open($)

    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /proj-a/ }))?.text).toContain('確認 1 · TODO 1')
    expect((await ui.find({ type: 'Text', text: /\(このセッション\)/ }))?.text).toContain('own')
    expect(await ui.find({ type: 'Text', text: /DB は Postgres/ })).toBeTruthy()
    expect(await ui.find({ type: 'Button', key: 'aaa-q1-c0' } as any)).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /推奨 はい/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /PR を見る/ })).toBeTruthy()
    expect(await ui.find({ type: 'Button', key: 'aaa-t1-l0' } as any)).toBeTruthy()
    expect(await ui.find({ type: 'Button', key: 'aaa-t1-note' } as any)).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /gcloud にログイン/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /答えた確認|済んだ TODO|古いセッション|全部済み/ })).toBeFalsy()
    expect(await ui.find({ type: 'Text', text: /慣れている/ })).toBeFalsy()
    // The session with a question comes first.
    const headings = await ui.findAll({ type: 'Text', text: /^┃ .*確認 \d+ · TODO \d+/ })
    expect(headings.length).toBe(2)
    expect(headings[0]!.text).toContain('proj-a')
    await ui.unmount()
  })
}

test('nothing waiting shows one line', async ($, on) => {
  setup(on)
  await open($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /待っているものはありません/ })).toBeTruthy()
  await ui.unmount()
})

test('a choice and a done go to the inbox, show as sent, and leave once the session file drops them', async ($, on) => {
  const { session, inbox, clock } = setup(on)
  twoSessions(session)
  await open($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  await ui.press({ key: 'aaa-q1-c1' })
  await ui.press({ key: 'own-t1-done' })
  const a = inbox('aaa')
  expect(a.length).toBe(1)
  expect(a[0]!.path.endsWith('.json')).toBe(true)
  expect(a[0]!.body).toEqual({ version: 1, action: 'answer', itemId: 'q1', value: 'いいえ', from: 'orchestrator', at: NOW })
  expect(inbox('own')[0]!.body).toEqual({ version: 1, action: 'done', itemId: 't1', from: 'orchestrator', at: NOW })
  expect(await ui.find({ type: 'Button', key: 'aaa-q1-c1' } as any)).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: /送信済み/ })).toBeTruthy()

  // The owning session answers it and rewrites its file.
  session('aaa', { label: 'proj-a', updatedAt: NOW + 1_000, items: [{ id: 'q1', kind: 'question', text: 'DB は Postgres？', isDone: true, answer: 'いいえ' }] })
  await clock.advance(2_000)
  expect(await ui.find({ type: 'Text', text: /DB は Postgres/ })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: /proj-a/ })).toBeFalsy()
  await ui.unmount()
})

test('a request nobody takes up is pressable again after 30 seconds', async ($, on) => {
  const { session, clock } = setup(on)
  twoSessions(session)
  await open($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'aaa-q1-c0' })
  await clock.advance(20_000)
  expect(await ui.find({ type: 'Button', key: 'aaa-q1-c0' } as any)).toBeFalsy()
  await clock.advance(12_000)
  expect(await ui.find({ type: 'Button', key: 'aaa-q1-c0' } as any)).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /送信済み/ })).toBeFalsy()
  await ui.unmount()
})

test('an unknown version and broken JSON are skipped', async ($, on) => {
  const { files, session } = setup(on)
  session('v2', { version: 2, items: [{ id: 't1', kind: 'todo', text: '未来の形式', isDone: false }] })
  files.set(`${ROOT}/sessions/bad.json`, '{"version":1,')
  files.set(`${ROOT}/sessions/half.json.tmp`, '{')
  session('fine', { items: [{ id: 't1', kind: 'todo', text: 'ちゃんと読める', isDone: false }] })
  await open($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /ちゃんと読める/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /未来の形式/ })).toBeFalsy()
  await ui.unmount()
})

test('it reads the sessions only while the pane is open', async ($, on) => {
  const { session, lists, clock, close } = setup(on)
  twoSessions(session)
  await $.session.start({ cwd: '/w/own', surface: 'terminal', isInteractive: true })
  await clock.advance(10_000)
  expect(lists.length).toBe(0)

  await $.command.run({ command: 'orchestrator', args: '' } as any)
  const first = lists.length
  expect(first).toBeGreaterThan(0)
  await clock.advance(4_000)
  expect(lists.length).toBeGreaterThan(first)

  close()
  await clock.advance(2_000)
  const after = lists.length
  await clock.advance(10_000)
  expect(lists.length).toBe(after)
})

test('inside herdr another session heading has 移動, which focuses its pane', async ($, on) => {
  const { session, runs, toasts, exitOf } = setup(on, { HERDR_ENV: '1' })
  twoSessions(session)
  session('own', { herdrPaneId: 'w1:p1', items: [{ id: 't1', kind: 'todo', text: 'x', isDone: false }] })
  await open($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Button', key: 'own-move' } as any)).toBeFalsy()
  await ui.press({ key: 'aaa-move' })
  expect(runs.some(r => r.join(' ') === 'herdr agent focus w1:p2')).toBe(true)

  exitOf.herdr = 1
  await ui.press({ key: 'aaa-move' })
  expect(toasts.some(t => /移動できませんでした/.test(t))).toBe(true)
  await ui.unmount()
})

test('outside herdr there is no 移動', async ($, on) => {
  const { session } = setup(on)
  twoSessions(session)
  await open($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Button', key: 'aaa-move' } as any)).toBeFalsy()
  await ui.unmount()
})

test('開く opens the note and a link button opens the link with the OS opener', async ($, on) => {
  const { session, runs } = setup(on)
  twoSessions(session)
  await open($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'aaa-t1-note' })
  await ui.press({ key: 'aaa-t1-l0' })
  expect(runs).toContainEqual(['/usr/bin/open', '/n/1.md'])
  expect(runs).toContainEqual(['/usr/bin/open', 'https://github.com/o/r/pull/1'])
  await ui.unmount()
})

test('noteOpener sets the command that opens a note', { options: { noteOpener: 'code {path}' } }, async ($, on) => {
  const { session, runs } = setup(on)
  twoSessions(session)
  await open($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'aaa-t1-note' })
  expect(runs).toContainEqual(['code', '/n/1.md'])
  await ui.unmount()
})
