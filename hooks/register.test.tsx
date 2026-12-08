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

test('a TODO note stays folded until its memo button is pressed', async ($, on) => {
  engine(on, [])
  on('process.run', () => ({ value: ok('/home/me\n') }))
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await $.tool.call({
    tool: 'mcp__ask-todo__todo',
    action: 'add',
    text: 'PRD にコメント',
    note: '1. スレを読む\n2. 懸念を3つ書く',
  } as any)
  await $.tool.call({ tool: 'mcp__ask-todo__todo', action: 'add', text: 'メモなし' } as any)
  await $.tool.call({ tool: 'mcp__ask-todo__todo', action: 'note', id: 't2', note: '完了条件: 返信したら' } as any)

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Button', key: 't1-note' })).toBeTruthy()
  expect(await ui.find({ type: 'Button', key: 't2-note' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /懸念を3つ書く/ })).toBeFalsy()
  await ui.press({ key: 't1-note' })
  expect(await ui.find({ type: 'Text', text: /懸念を3つ書く/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /完了条件/ })).toBeFalsy()
  await ui.press({ key: 't1-note' })
  expect(await ui.find({ type: 'Text', text: /懸念を3つ書く/ })).toBeFalsy()
  await ui.unmount()
})

test('pressing a TODO title opens its details and only the checkbox completes it', async ($, on) => {
  engine(on, [])
  on('process.run', () => ({ value: ok('/home/me\n') }))
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'mcp__ask-todo__todo', action: 'add', text: 'PRD にコメント', note: '1. スレを読む' } as any)

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 't1-title' })
  expect(await ui.find({ type: 'Text', text: /スレを読む/ })).toBeTruthy()
  expect(String(await $.tool.call({ tool: 'mcp__ask-todo__todo', action: 'list' } as any).then((r: any) => r.result))).toContain('t1')
  await ui.press({ key: 't1-check' })
  expect(String(await $.tool.call({ tool: 'mcp__ask-todo__todo', action: 'list' } as any).then((r: any) => r.result))).not.toContain('t1')
  await ui.unmount()
})

test('a URL in a TODO note is a link button', async ($, on) => {
  engine(on, [])
  const runs: string[][] = []
  on('process.run', (_: unknown, e: { argv: string[] }) => {
    runs.push(e.argv)

    return { value: ok('/home/me\n') }
  })
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await $.tool.call({
    tool: 'mcp__ask-todo__todo',
    action: 'add',
    text: 'アジェンダにコメント',
    note: 'アジェンダ: https://docs.google.com/document/d/abc/edit',
  } as any)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 't1-title' })
  await ui.press({ key: 't1-n0-l0' })
  expect(runs.some(r => r.join(' ') === '/usr/bin/open https://docs.google.com/document/d/abc/edit')).toBe(true)
  await ui.unmount()
})
