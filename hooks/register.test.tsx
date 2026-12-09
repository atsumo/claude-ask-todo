import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'ask-todo',
  component: 'Pane',
  requestId: 'ask-todo',
  props: {
    title: '確認・TODO',
    isFocused: false,
    bodyColumns: 50,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

const engine = (on: any, submitted: string[], toasts: string[] = []) => {
  on('command.register', () => ({ value: { command: 'board' } }))
  on('tool.register', (_: unknown, e: { name: string }) => ({
    value: { tool: `mcp__ask-todo__${e.name}` },
  }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', (_: unknown, e: { text: string }) => {
    toasts.push(e.text)

    return { value: undefined }
  })
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('tool.call', (_: unknown, e: { tool: string }) =>
    e.tool.startsWith('mcp__claude-artifacts__')
      ? { result: 'published https://claude.ai/artifacts/abc-123 ok' }
      : { result: {} },
  )
  on('prompt.submit', (_: unknown, e: { text: string }) => {
    submitted.push(e.text)

    return { text: e.text }
  })
}

for (const surface of ['terminal', 'desktop'] as const) {
  test(`a choice pressed answers the question as a prompt (${surface})`, async ($, on) => {
    const submitted: string[] = []
    engine(on, submitted)
    await $.session.start({ cwd: '/', surface, isInteractive: true })

    const asked = await $.tool.call({
      tool: 'mcp__ask-todo__ask',
      question: 'DB は Postgres でよい？',
      choices: ['はい', 'SQLite にする'],
    } as any)
    expect(String((asked as any).result)).toContain('q1')

    await $.tool.call({ tool: 'mcp__ask-todo__todo', action: 'add', text: 'gcloud にログイン' } as any)

    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /DB は Postgres/ }))?.text).toContain('q1')

    await ui.press({ key: 'q1-c1' })
    expect(submitted[0]).toBe('確認 q1「DB は Postgres でよい？」への回答: SQLite にする')
    expect((await ui.find({ type: 'Text', text: /待っている確認はありません/ }))).toBeTruthy()

    const listed = await $.tool.call({ tool: 'mcp__ask-todo__todo', action: 'list' } as any)
    expect(String((listed as any).result)).toContain('[t1] TODO: gcloud にログイン')
    await ui.unmount()
  })
}

test('outputs and references are recorded from tool calls', async ($, on) => {
  engine(on, [])
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Read', file_path: '/proj/docs/a.md' } as any)
  await $.tool.call({ tool: 'WebFetch', url: 'https://example.com/x', prompt: 'p' } as any)
  await $.tool.call({ tool: 'Write', file_path: '/proj/out.md', content: 'x' } as any)
  await $.tool.call({ tool: 'mcp__claude-artifacts__publish_version', title: 'Weekly report', content: '<!DOCTYPE html>' } as any)

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /MADE 2/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /SEEN 2/ })).toBeTruthy()
  expect(await ui.find({ type: 'Button', key: 'open-https://claude.ai/artifacts/abc-123' } as any)).toBeTruthy()
  expect(await ui.find({ type: 'Button', key: 'open-/proj/docs/a.md' } as any)).toBeTruthy()
  await ui.unmount()
})

const ok = (stdout = '') => ({ exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false })

test('pressing a row opens it in terminal-browser, retrying with a browser key', async ($, on) => {
  engine(on, [])
  const runs: string[][] = []
  on('process.run', (_: unknown, e: { readonly argv: readonly string[] }) => {
    if (e.argv[0] === 'printenv') return { value: ok('/home/me\n') }
    if (e.argv[0] === 'uname') return { value: ok('Darwin\n') }
    if (e.argv[0] === 'find') return { value: ok() }
    runs.push([...e.argv])
    const isFirst = runs.length === 1

    return {
      value: isFirst
        ? { ...ok(), exitCode: 1, stderr: 'terminal-browser: 2 browsers in this tab, so say which with --browser:\n  92272-1 (window:x) file:///a\n  92272-2 (window:y) file:///b\n' }
        : ok(),
    }
  })
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'WebFetch', url: 'https://example.com/x', prompt: 'p' } as any)

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'open-https://example.com/x' })
  expect(runs[0]?.slice(2)).toEqual(['new-tab', 'https://example.com/x'])
  expect(runs[1]?.slice(2)).toEqual(['new-tab', '--browser', '92272-1', 'https://example.com/x'])
  await ui.unmount()
})

test('a code file opens as a highlighted page in terminal-browser, and a missing one says so', async ($, on) => {
  const toasts: string[] = []
  engine(on, [], toasts)
  const runs: string[][] = []
  const written = new Map<string, string>()
  on('process.run', (_: unknown, e: { readonly argv: readonly string[] }) => {
    if (e.argv[0] === 'printenv') return { value: ok('/home/me\n') }
    if (e.argv[0] === 'uname') return { value: ok('Darwin\n') }
    if (e.argv[0] === 'find') return { value: ok() }
    runs.push([...e.argv])

    return { value: ok() }
  })
  on('fs.exists', (_: unknown, e: { path: string }) => ({ value: e.path === '/proj/a.tsx' }))
  on('fs.read', (_: unknown, e: { path: string }) => ({
    value: e.path === '/proj/a.tsx' ? 'const a = <b>1</b>\n// x' : e.path.endsWith('.css') ? '.hljs{}' : 'var hljs={}',
  }))
  on('fs.write', (_: unknown, e: { path: string; text: string }) => {
    written.set(e.path, e.text)

    return { value: undefined }
  })
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Read', file_path: '/proj/a.tsx' } as any)
  await $.tool.call({ tool: 'Read', file_path: '/proj/gone.ts' } as any)

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'open-/proj/a.tsx' })
  for (let i = 0; i < 200 && !runs.some(r => r.includes('new-tab')); i++) await Promise.resolve()
  const page = [...written.keys()].find(p => p.startsWith('/home/me/.cache/ask-todo/code/'))
  expect(page).toBeTruthy()
  expect(written.get(page!)).toContain('class="language-typescript"')
  expect(written.get(page!)).toContain('const a = &lt;b&gt;1&lt;/b&gt;')
  expect(runs.find(r => r.includes('new-tab'))?.slice(2)).toEqual(['new-tab', `file://${page}`])

  await ui.press({ key: 'open-/proj/gone.ts' })
  for (let i = 0; i < 200 && !toasts.some(t => t.includes('gone.ts')); i++) await Promise.resolve()
  expect(toasts).toContain('ファイルがありません: /proj/gone.ts')
  await ui.unmount()
})

test('an html output is captured headless and previewed under its row', async ($, on) => {
  engine(on, [])
  const runs: string[][] = []
  on('process.run', (_: unknown, e: { readonly argv: readonly string[] }) => {
    if (e.argv[0] === 'printenv') return { value: ok('/home/me\n') }
    if (e.argv[0] === 'uname') return { value: ok('Darwin\n') }
    if (e.argv[0] === 'find') return { value: ok() }
    runs.push([...e.argv])

    return { value: ok() }
  })
  on('fs.read', () => ({ value: { base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==' } }))
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Write', file_path: '/proj/report.html', content: '<html></html>' } as any)
  for (let i = 0; i < 500 && !runs.some(r => r.includes('screenshot')); i++) await Promise.resolve()
  for (let i = 0; i < 3000; i++) await Promise.resolve()

  const shots = runs.filter(r => r[1] === 'agent-browser')
  expect(shots.some(r => r.includes('open') && r.includes('file:///proj/report.html'))).toBe(true)
  expect(shots.some(r => r.includes('screenshot') && r.some(a => a.startsWith('/home/me/.cache/ask-todo/previews/')))).toBe(true)

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Image' } as any)).toBeTruthy()
  await ui.unmount()
})

const BAND = {
  plugin: 'ask-todo',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

test('the band shows the oldest question with digit hotkeys and answers it', async ($, on) => {
  const submitted: string[] = []
  engine(on, submitted)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'mcp__ask-todo__ask', question: 'A?', choices: ['x', 'y'], recommended: 'y。速い' } as any)
  await $.tool.call({ tool: 'mcp__ask-todo__ask', question: 'B?', choices: ['p', 'q'] } as any)

  const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(JSON.stringify(await pane.find({ type: 'Button', key: 'q1-c1' } as any))).not.toContain('"hotkey"')
  expect(await pane.find({ type: 'Text', text: /y。速い/ })).toBeTruthy()
  expect(JSON.stringify(await pane.find({ type: 'Input', key: 'q1-free' } as any))).toContain('その他')
  await pane.unmount()

  const band = await $.ui.mount({ ...BAND, surface: 'terminal' } as any)
  expect(JSON.stringify(await band.find({ type: 'Button', key: 'band-c1' } as any))).toContain('"hotkey":"2"')
  expect(await band.find({ type: 'Text', text: /\+1/ })).toBeTruthy()
  await band.press({ key: 'band-c1' })
  expect(submitted[0]).toBe('確認 q1「A?」への回答: y')
  await band.unmount()
})

test('the band stays empty with nothing open, and shows counts with only todos', async ($, on) => {
  on('ui.render', { component: 'AbovePrompt' } as any, ($: any, e: any) => {
    const { Text } = $.ui.resolve(e)

    return <Text>engine</Text>
  })
  engine(on, [])
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const empty = await $.ui.mount({ ...BAND, surface: 'terminal' } as any)
  expect(await empty.find({ type: 'Text', text: /engine/ })).toBeTruthy()
  await empty.unmount()

  await $.tool.call({ tool: 'mcp__ask-todo__todo', action: 'add', text: 'login' } as any)
  const band = await $.ui.mount({ ...BAND, surface: 'terminal' } as any)
  expect(await band.find({ type: 'Text', text: /ASK 0 · TODO 0\/1/ })).toBeTruthy()
  await band.unmount()
})

test('a TODO row keeps its links out of the text, fits wide text on one line, and opens a link', async ($, on) => {
  engine(on, [])
  const runs: string[][] = []
  on('process.run', (_: unknown, e: { readonly argv: readonly string[] }) => {
    if (e.argv[0] === 'printenv') return { value: ok('/home/me\n') }
    if (e.argv[0] === 'uname') return { value: ok('Darwin\n') }
    if (e.argv[0] === 'find') return { value: ok() }
    runs.push([...e.argv])

    return { value: ok() }
  })
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  const url = 'https://mercari.enterprise.slack.com/archives/C0C74LK2Z36/p1796695332909909'
  await $.tool.call({
    tool: 'mcp__ask-todo__todo',
    action: 'add',
    text: `【12/9】O3定例アジェンダ：Opsで何を開発するかのイメージを用意（yohei-san） ${url}`,
  } as any)
  await $.tool.call({ tool: 'mcp__ask-todo__todo', action: 'add', text: 'PRD を読む https://app.notion.com/p/abc' } as any)

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const check = await ui.find({ type: 'Button', key: 't1-check' })
  const row = await ui.find({ type: 'Button', key: 't1-title' })
  const label =
    String((check as any)?.props?.label ?? (check as any)?.text ?? '') +
    String((row as any)?.props?.label ?? (row as any)?.text ?? '')
  expect(label).not.toContain('https://')
  expect(label).toContain('[ ] t1')
  // 50 columns less padding: the wide text is cut by cells, so the row plus its link stays on one line.
  const cellsOf = (s: string) => [...s].reduce((n, ch) => n + ((ch.codePointAt(0) ?? 0) >= 0x2e80 ? 2 : 1), 0)
  expect(label).not.toContain('【12/9】')
  expect(cellsOf(label) + cellsOf(' ↗slack') + cellsOf('  12/9')).toBeLessThanOrEqual(47)
  expect((await ui.find({ type: 'Text', text: /12\/9/ }))?.text).toContain('12/9')

  await ui.press({ key: 't1-l0' })
  // Links go to the default browser through macOS open, not terminal-browser.
  expect(runs[0]).toEqual(['/usr/bin/open', url])
  await ui.press({ key: 't2-l0' })
  expect(runs[1]).toEqual(['/usr/bin/open', 'https://app.notion.com/p/abc'])
  await ui.unmount()
})

test('TODOs are grouped by the deadline in their leading tag, with done ones last', async ($, on) => {
  engine(on, [])
  on('process.run', () => ({ value: ok('/home/me\n') }))
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  for (const text of ['【期限切れ?】出張報告を提出', '名刺を受け取る', '【期限切れ?】Concur を再申請']) {
    await $.tool.call({ tool: 'mcp__ask-todo__todo', action: 'add', text } as any)
  }
  await $.tool.call({ tool: 'mcp__ask-todo__todo', action: 'done', id: 't3' } as any)

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /期限切れ\s+1/ }))?.text).toBeTruthy()
  expect((await ui.find({ type: 'Text', text: /期限なし\s+1/ }))?.text).toBeTruthy()
  expect((await ui.find({ type: 'Text', text: /完了\s+1/ }))?.text).toBeTruthy()
  const overdue = await ui.find({ type: 'Button', key: 't1-title' })
  expect(String((overdue as any)?.props?.label ?? (overdue as any)?.text)).toContain('出張報告を提出')
  expect(String((overdue as any)?.props?.label ?? (overdue as any)?.text)).not.toContain('【')
  await ui.unmount()
})

test('the TODO header holds the add and clear buttons, and add opens the input', async ($, on) => {
  engine(on, [])
  on('process.run', () => ({ value: ok('/home/me\n') }))
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'mcp__ask-todo__todo', action: 'add', text: 'a' } as any)
  await $.tool.call({ tool: 'mcp__ask-todo__todo', action: 'done', id: 't1' } as any)

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Input', key: 'todo-add' })).toBeFalsy()
  expect(await ui.find({ type: 'Button', key: 'todo-clear' })).toBeTruthy()
  await ui.press({ key: 'todo-add-toggle' })
  expect(await ui.find({ type: 'Input', key: 'todo-add' })).toBeTruthy()
  await ui.unmount()
})

test('the linkOpener option sends TODO links to terminal-browser', { options: { linkOpener: 'terminal-browser' } }, async ($, on) => {
  engine(on, [])
  const runs: string[][] = []
  on('process.run', (_: unknown, e: { readonly argv: readonly string[] }) => {
    if (e.argv[0] === 'printenv') return { value: ok('/home/me\n') }
    if (e.argv[0] === 'uname') return { value: ok('Darwin\n') }
    if (e.argv[0] === 'find') return { value: ok() }
    runs.push([...e.argv])

    return { value: ok() }
  })
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'mcp__ask-todo__todo', action: 'add', text: 'PRD を読む https://app.notion.com/p/abc' } as any)

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 't1-l0' })
  expect(runs[0]?.slice(2)).toEqual(['new-tab', 'https://app.notion.com/p/abc'])
  await ui.unmount()
})

test('pressing a TODO title opens its details and only the checkbox completes it', async ($, on) => {
  notesEngine(on)
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  const title = 'PRD にコメントする前に、関係者の懸念をスレッドから拾って三つにまとめておく'
  await todo($, { action: 'add', text: `${title} https://app.notion.com/p/abc`, note: '1. スレを読む\n2. 懸念を書く' })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  // Text keys do not reach the drawn tree, so the full title is found by its words.
  expect(await ui.find({ type: 'Text', text: title })).toBeFalsy()
  await ui.press({ key: 't1-title' })
  expect(await ui.find({ type: 'Text', text: title })).toBeTruthy()
  expect(await ui.find({ type: 'Button', key: 't1-x0' } as any)).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /懸念を書く/ })).toBeFalsy()
  expect(await todo($, { action: 'list' })).toContain('t1')
  await ui.press({ key: 't1-check' })
  expect(await todo($, { action: 'list' })).not.toContain('t1')
  await ui.unmount()
})

// TODO notes are md files: a Map stands in for the disk, and runs records every command.
type NotesOpts = { home?: boolean; failOpen?: boolean; found?: string; env?: Record<string, string>; herdr?: 'ok' | 'fail' }
const notesEngine = (on: any, opts: NotesOpts = {}) => {
  const files = new Map<string, string>()
  const runs: string[][] = []
  const toasts: string[] = []
  const session = { id: 's1' }
  const failRead = new Set<string>()
  const reads: string[] = []
  engine(on, [], toasts)
  on('session.id', () => ({ value: session.id }))
  on('fs.write', (_: unknown, e: { path: string; text: string }) => {
    files.set(e.path, e.text)

    return { value: undefined }
  })
  on('fs.read', (_: unknown, e: { path: string }) => {
    reads.push(e.path)

    return files.has(e.path) && !failRead.has(e.path) ? { value: files.get(e.path) } : { deny: 'missing' }
  })
  on('fs.exists', (_: unknown, e: { path: string }) => ({ value: files.has(e.path) }))
  on('fs.list', (_: unknown, e: { path: string }) => ({
    value: [...files.keys()]
      .filter(p => p.startsWith(`${e.path}/`) && !p.slice(e.path.length + 1).includes('/'))
      .map(p => ({ name: p.slice(e.path.length + 1), kind: 'file' })),
  }))
  on('process.run', (_: unknown, e: { readonly argv: readonly string[] }) => {
    const [cmd, arg] = e.argv
    if (cmd === 'printenv') {
      const env: Record<string, string> = { ...(opts.home === false ? {} : { HOME: '/home/me' }), ...opts.env }

      return { value: env[arg!] ? ok(`${env[arg!]}\n`) : { ...ok(), exitCode: 1 } }
    }
    if (cmd === 'uname') return { value: ok('Darwin\n') }
    runs.push([...e.argv])
    if (cmd === 'mv') {
      const text = files.get(e.argv[2]!)
      if (text !== undefined) files.set(e.argv[3]!, text)
      files.delete(e.argv[2]!)
    }
    if (opts.failOpen && (cmd === '/usr/bin/open' || cmd === 'code')) return { value: { ...ok(), exitCode: 1 } }
    if (cmd === 'find') return { value: ok(opts.found ?? '') }
    if (cmd === 'herdr') {
      if (opts.herdr !== 'ok') return { value: { ...ok(), exitCode: 1, stderr: 'not in herdr' } }
      if (e.argv[2] === 'split') return { value: ok('{"id":"x","result":{"pane":{"pane_id":"1-3","workspace_id":"1"}}}\n') }
    }

    return { value: ok() }
  })

  return { files, runs, toasts, session, failRead, reads }
}

const todo = async ($: any, input: Record<string, unknown>) =>
  String(((await $.tool.call({ tool: 'mcp__ask-todo__todo', ...input })) as any).result)
const todoRaw = ($: any, input: Record<string, unknown>) => $.tool.call({ tool: 'mcp__ask-todo__todo', ...input })
const notesOf = (files: Map<string, string>) =>
  [...files.keys()].filter(p => p.startsWith('/home/me/.cache/ask-todo/notes/') && p.endsWith('.md'))

test('a TODO note lives in a md file that Claude appends to', async ($, on) => {
  const { files } = notesEngine(on)
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await todo($, { action: 'add', text: 'PRD にコメント', note: '1. スレを読む' })
  const notes = notesOf(files)
  expect(notes.length).toBe(1)
  const path = notes[0]!
  expect(path.startsWith('/home/me/.cache/ask-todo/notes/s1/')).toBe(true)
  expect(path).not.toContain('/t1.md')
  expect(files.get(path)).toBe('1. スレを読む')
  expect(await todo($, { action: 'list' })).toContain(`📝 ${path}`)

  files.set(path, '書き換えた')
  await todo($, { action: 'note', id: 't1', note: '追記' })
  expect(files.get(path)).toBe('書き換えた\n\n追記\n')
  await todo($, { action: 'note', id: 't1', note: '全部', mode: 'replace' })
  expect(files.get(path)).toBe('全部')
  await todo($, { action: 'note', id: 't1', note: '' })
  expect(files.get(path)).toBe('')
  expect(await todo($, { action: 'list' })).toContain(`📝 ${path}`)
})

test('removing a TODO keeps its md file', async ($, on) => {
  const { files } = notesEngine(on)
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await todo($, { action: 'add', text: 'a', note: 'メモ' })
  const path = notesOf(files)[0]!
  await todo($, { action: 'remove', id: 't1' })
  expect(files.has(path)).toBe(true)
})

test('a reused TODO id gets a fresh note file', async ($, on) => {
  const { files } = notesEngine(on)
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await todo($, { action: 'add', text: 'a', note: 'A' })
  const first = notesOf(files)[0]!
  await todo($, { action: 'remove', id: 't1' })
  await todo($, { action: 'add', text: 'b', note: 'B' })
  const listed = await todo($, { action: 'list' })
  expect(listed).toContain('[t1]')
  expect(listed).not.toContain(first)
  expect(files.get(first)).toBe('A')
  expect(notesOf(files).length).toBe(2)
})

test('a legacy note string moves to a file without losing the item', async ($, on) => {
  const { files } = notesEngine(on)
  // Items stored by the earlier build, under the same shape tag, until the first write.
  const legacy = { shape: 'items-1', value: [{ id: 't1', kind: 'todo', text: 'x', note: '古いメモ', isDone: false }] }
  on('state.get', async (_: unknown, e: { key: string }, next: any) => {
    const got = await next(e)

    return e.key === 'items' && !got.value?.version ? { value: { version: 0, value: legacy } } : got
  })
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  const listed = await todo($, { action: 'list' })
  expect(listed).toContain('[t1]')
  expect(listed).toContain('📝 /home/me/.cache/ask-todo/notes/')
  expect(notesOf(files).map(p => files.get(p))).toEqual(['古いメモ'])
})

test('the note path stays fixed across a session id change', async ($, on) => {
  const { files, session } = notesEngine(on)
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await todo($, { action: 'add', text: 'a', note: '最初' })
  session.id = 's2'
  await todo($, { action: 'note', id: 't1', note: '追記' })
  const notes = notesOf(files)
  expect(notes.length).toBe(1)
  expect(notes[0]!.startsWith('/home/me/.cache/ask-todo/notes/s1/')).toBe(true)
  expect(files.get(notes[0]!)).toBe('最初\n\n追記\n')
})

test('without a home or ASK_TODO_DIR, note is refused and add still works', async ($, on) => {
  const { files } = notesEngine(on, { home: false })
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  expect(await todo($, { action: 'add', text: 'a', note: 'x' })).toContain('t1')
  expect(await todo($, { action: 'list' })).toContain('[t1] TODO: a')
  expect([...files.keys()].some(p => p.endsWith('.md'))).toBe(false)
  const refused = (await todoRaw($, { action: 'note', id: 't1', note: 'y' })) as any
  expect(String(refused.deny)).toContain('メモの置き場がありません')
})

const settle = async (done: () => boolean) => {
  for (let i = 0; i < 500 && !done(); i++) await Promise.resolve()
}

test('a TODO with a note shows no line of it, only an open button', async ($, on) => {
  const { files, runs, reads } = notesEngine(on)
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await todo($, { action: 'add', text: 'PRD にコメント', note: '# 背景\n\n1. スレを読む\n2. 懸念を3つ書く' })
  const path = notesOf(files)[0]!

  const before = reads.length
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  // Drawing never reads the note file.
  expect(reads.slice(before)).not.toContain(path)
  expect(await ui.find({ type: 'Text', text: /背景/ })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: /スレを読む/ })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: /懸念を3つ書く/ })).toBeFalsy()
  expect(await ui.find({ type: 'Button', key: 't1-addnote' } as any)).toBeFalsy()
  await ui.press({ key: 't1-open' })
  await settle(() => runs.some(r => r[0] === '/usr/bin/open'))
  expect(runs).toContainEqual(['/usr/bin/open', path])
  await ui.unmount()
})

test('a TODO without a note offers +memo, which creates and opens the file', async ($, on) => {
  const { files, runs } = notesEngine(on)
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await todo($, { action: 'add', text: 'メモなし' })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Button', key: 't1-open' } as any)).toBeFalsy()
  await ui.press({ key: 't1-addnote' })
  await settle(() => runs.some(r => r[0] === '/usr/bin/open'))
  const path = notesOf(files)[0]!
  expect(files.get(path)).toBe('')
  expect(runs).toContainEqual(['/usr/bin/open', path])
  expect(await ui.find({ type: 'Button', key: 't1-open' } as any)).toBeTruthy()
  await ui.unmount()
})

test('the noteOpener option opens notes with its command', { options: { noteOpener: 'code -r {path}' } }, async ($, on) => {
  const { files, runs } = notesEngine(on)
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await todo($, { action: 'add', text: 'a', note: 'メモ' })
  const path = notesOf(files)[0]!

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 't1-open' })
  await settle(() => runs.some(r => r[0] === 'code'))
  expect(runs).toContainEqual(['code', '-r', path])
  await ui.unmount()
})

test('a failing opener shows a toast', async ($, on) => {
  const { toasts } = notesEngine(on, { failOpen: true })
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await todo($, { action: 'add', text: 'a', note: 'メモ' })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 't1-open' })
  await settle(() => toasts.some(t => /開けませんでした/.test(t)))
  expect(toasts.some(t => /開けませんでした/.test(t))).toBe(true)
  await ui.unmount()
})

test('without a note folder, no memo buttons are drawn', async ($, on) => {
  notesEngine(on, { home: false })
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await todo($, { action: 'add', text: 'a' })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Button', key: 't1-check' } as any)).toBeTruthy()
  expect(await ui.find({ type: 'Button', key: 't1-addnote' } as any)).toBeFalsy()
  expect(await ui.find({ type: 'Button', key: 't1-open' } as any)).toBeFalsy()
  await ui.unmount()
})

test('old notes nobody points at are swept at session start', async ($, on) => {
  const root = '/home/me/.cache/ask-todo'
  const { files, runs } = notesEngine(on, { found: `${root}/notes/old/a.md\n${root}/notes/live/b.md\n` })
  files.set(`${root}/sessions/x.json`, JSON.stringify({ version: 1, items: [{ id: 't1', kind: 'todo', text: 'b', notePath: `${root}/notes/live/b.md`, isDone: false }] }))
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  // Wait the sweep out: it rm's a.md before it would get to b.md.
  await settle(() => runs.filter(r => r[0] === 'rmdir').length >= 2)
  expect(runs.find(r => r[0] === 'find')?.slice(1)).toEqual([`${root}/notes`, '-name', '*.md', '-mtime', '+30'])
  expect(runs).toContainEqual(['rm', '-f', `${root}/notes/old/a.md`])
  expect(runs.some(r => r[0] === 'rm' && r.includes(`${root}/notes/live/b.md`))).toBe(false)
})

test('a legacy note that shows up mid-session goes to its file when +memo is pressed', async ($, on) => {
  const { files, runs } = notesEngine(on)
  const legacy = { shape: 'items-1', value: [{ id: 't1', kind: 'todo', text: 'x', note: '古いメモ', isDone: false }] }
  let isUpdated = false
  on('state.get', async (_: unknown, e: { key: string }, next: any) => {
    const got = await next(e)

    return isUpdated && e.key === 'items' && !got.value?.version ? { value: { version: 0, value: legacy } } : got
  })
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  isUpdated = true

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 't1-addnote' })
  await settle(() => runs.some(r => r[0] === '/usr/bin/open'))
  const notes = notesOf(files)
  expect(notes.map(p => files.get(p))).toEqual(['古いメモ'])
  expect(runs).toContainEqual(['/usr/bin/open', notes[0]!])
  await ui.unmount()
})

test('the session file names every note path, done TODOs past the last ten included', async ($, on) => {
  const { files } = notesEngine(on)
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await todo($, { action: 'add', text: 'first', note: 'メモ' })
  const path = notesOf(files)[0]!
  for (let i = 0; i < 11; i++) await todo($, { action: 'add', text: `n${i}` })
  for (let i = 1; i <= 12; i++) await todo($, { action: 'done', id: `t${i}` })
  const body = JSON.parse(files.get('/home/me/.cache/ask-todo/sessions/s1.json')!)
  expect(body.items.some((one: any) => one.notePath === path)).toBe(false)
  expect(body.notePaths).toContain(path)
})

test('the sweep keeps notes a session file lists in notePaths', async ($, on) => {
  const root = '/home/me/.cache/ask-todo'
  const { files, runs } = notesEngine(on, { found: `${root}/notes/old/a.md\n${root}/notes/live/b.md\n` })
  files.set(`${root}/sessions/x.json`, JSON.stringify({ version: 1, items: [], notePaths: [`${root}/notes/live/b.md`] }))
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  // Wait the sweep out: it rm's a.md before it would get to b.md.
  await settle(() => runs.filter(r => r[0] === 'rmdir').length >= 2)
  expect(runs).toContainEqual(['rm', '-f', `${root}/notes/old/a.md`])
  expect(runs.some(r => r[0] === 'rm' && r.includes(`${root}/notes/live/b.md`))).toBe(false)
})

test('a blank append leaves the note alone, and an unreadable note is not overwritten', async ($, on) => {
  const { files, failRead } = notesEngine(on)
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await todo($, { action: 'add', text: 'a', note: '書いたこと' })
  const path = notesOf(files)[0]!
  await todo($, { action: 'note', id: 't1', note: '\n' })
  expect(files.get(path)).toBe('書いたこと')
  failRead.add(path)
  const refused = (await todoRaw($, { action: 'note', id: 't1', note: '追記' })) as any
  expect(String(refused.deny)).toContain('読めません')
  expect(files.get(path)).toBe('書いたこと')
})

const SPLIT = ['herdr', 'pane', 'split', '--current', '--direction', 'right', '--focus']

test('noteOpener pane splits a herdr pane and opens the note in the editor there', { options: { noteOpener: 'pane' } }, async ($, on) => {
  const { files, runs } = notesEngine(on, { env: { HERDR_ENV: '1' }, herdr: 'ok' })
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await todo($, { action: 'add', text: 'a', note: 'メモ' })
  const path = notesOf(files)[0]!

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 't1-open' })
  await settle(() => runs.some(r => r[2] === 'run'))
  expect(runs).toContainEqual(SPLIT)
  expect(runs).toContainEqual(['herdr', 'pane', 'run', '1-3', `nano '${path}'; exit`])
  expect(runs.some(r => r[0] === '/usr/bin/open')).toBe(false)
  await ui.unmount()
})

test('the pane editor is noteEditor, else $EDITOR, else nano', { options: { noteOpener: 'pane', noteEditor: 'vim -n' } }, async ($, on) => {
  const { files, runs } = notesEngine(on, { env: { HERDR_ENV: '1', EDITOR: 'hx' }, herdr: 'ok' })
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await todo($, { action: 'add', text: 'a', note: 'メモ' })
  const path = notesOf(files)[0]!

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 't1-open' })
  await settle(() => runs.some(r => r[2] === 'run'))
  expect(runs).toContainEqual(['herdr', 'pane', 'run', '1-3', `vim -n '${path}'; exit`])
  await ui.unmount()
})

test('without noteEditor the pane editor is $EDITOR', { options: { noteOpener: 'pane' } }, async ($, on) => {
  const { files, runs } = notesEngine(on, { env: { HERDR_ENV: '1', EDITOR: 'hx' }, herdr: 'ok' })
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await todo($, { action: 'add', text: 'a', note: 'メモ' })
  const path = notesOf(files)[0]!

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 't1-open' })
  await settle(() => runs.some(r => r[2] === 'run'))
  expect(runs).toContainEqual(['herdr', 'pane', 'run', '1-3', `hx '${path}'; exit`])
  await ui.unmount()
})

test('noteOpener pane outside herdr opens with the OS opener', { options: { noteOpener: 'pane' } }, async ($, on) => {
  const { files, runs } = notesEngine(on, { herdr: 'ok' })
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await todo($, { action: 'add', text: 'a', note: 'メモ' })
  const path = notesOf(files)[0]!

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 't1-open' })
  await settle(() => runs.some(r => r[0] === '/usr/bin/open'))
  expect(runs).toContainEqual(['/usr/bin/open', path])
  expect(runs.some(r => r[0] === 'herdr')).toBe(false)
  await ui.unmount()
})

test('a failed herdr split falls back to the OS opener', { options: { noteOpener: 'pane' } }, async ($, on) => {
  const { files, runs } = notesEngine(on, { env: { HERDR_ENV: '1' }, herdr: 'fail' })
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await todo($, { action: 'add', text: 'a', note: 'メモ' })
  const path = notesOf(files)[0]!

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 't1-open' })
  await settle(() => runs.some(r => r[0] === '/usr/bin/open'))
  expect(runs).toContainEqual(SPLIT)
  expect(runs).toContainEqual(['/usr/bin/open', path])
  await ui.unmount()
})

test('with the hub off, a session still lists its notes in keep/ and writes no session file', async ($, on) => {
  const root = '/home/me/.cache/ask-todo'
  const { files } = notesEngine(on, { env: { ASK_TODO_HUB: '0' } })
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await todo($, { action: 'add', text: 'a', note: 'メモ' })
  const path = notesOf(files)[0]!
  expect(files.has(`${root}/sessions/s1.json`)).toBe(false)
  const kept = JSON.parse(files.get(`${root}/keep/s1.json`)!)
  expect(kept.sessionId).toBe('s1')
  expect(kept.notePaths).toEqual([path])
})

test("another session's sweep keeps the notes a hub-off session lists in keep/", async ($, on) => {
  const root = '/home/me/.cache/ask-todo'
  const { files, runs } = notesEngine(on, { found: `${root}/notes/old/a.md\n${root}/notes/off/c.md\n` })
  files.set(`${root}/sessions/x.json`, JSON.stringify({ version: 1, items: [] }))
  files.set(`${root}/keep/y.json`, JSON.stringify({ version: 1, sessionId: 'y', notePaths: [`${root}/notes/off/c.md`] }))
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await settle(() => runs.filter(r => r[0] === 'rmdir').length >= 2)
  expect(runs).toContainEqual(['rm', '-f', `${root}/notes/old/a.md`])
  expect(runs.some(r => r[0] === 'rm' && r.includes(`${root}/notes/off/c.md`))).toBe(false)
})
