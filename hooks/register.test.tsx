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

const engine = (on: any, submitted: string[]) => {
  on('command.register', () => ({ value: { command: 'board' } }))
  on('tool.register', (_: unknown, e: { name: string }) => ({
    value: { tool: `mcp__ask-todo__${e.name}` },
  }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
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
