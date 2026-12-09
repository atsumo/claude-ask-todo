import { expect, mock, test } from 'claude-code/testing'

// The hub bridge: each change is mirrored to sessions/<id>.json, and an inbox request answers
// the question as a press in the pane would.
const setup = (on: any, extraEnv: Record<string, string> = {}) => {
  const files = new Map<string, string>()
  const submitted: string[] = []
  const env: Record<string, string> = { HOME: '/h', REX_SESSION: 'session:rx1', REX_BLOCK: 'block:b1', ...extraEnv }

  on('command.register', () => ({ value: { command: 'board' } }))
  on('tool.register', (_: unknown, e: { name: string }) => ({ value: { tool: `mcp__ask-todo__${e.name}` } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'sid-1' }))
  const clock = mock.clock(on, { now: 1_000_000 })
  on('fs.write', (_: unknown, e: { path: string; text: string }) => {
    files.set(e.path, e.text)

    return { value: undefined }
  })
  on('fs.read', (_: unknown, e: { path: string }) =>
    files.has(e.path) ? { value: files.get(e.path) } : { error: 'missing' },
  )
  on('fs.list', (_: unknown, e: { path: string }) => ({
    value: [...files.keys()]
      .filter(p => p.startsWith(`${e.path}/`))
      .map(p => ({ name: p.slice(e.path.length + 1), kind: 'file' })),
  }))
  on('process.run', (_: unknown, e: { argv: string[] }) => {
    const [cmd, ...args] = e.argv
    if (cmd === 'printenv') {
      const v = env[args[0]!]

      return { value: v ? { exitCode: 0, stdout: `${v}\n`, stderr: '' } : { exitCode: 1, stdout: '', stderr: '' } }
    }
    if (cmd === 'rex') {
      return {
        value: {
          exitCode: 0,
          stdout: JSON.stringify({ sessions: [{ session_id: 'session:rx1', label: 'progos-exam' }] }),
          stderr: '',
        },
      }
    }
    if (cmd === 'mv') {
      files.set(args[2]!, files.get(args[1]!) ?? '')
      files.delete(args[1]!)
    }
    if (cmd === 'rm') files.delete(args[1]!)

    return { value: { exitCode: 0, stdout: '', stderr: '' } }
  })
  on('prompt.submit', (_: unknown, e: { text: string }) => {
    submitted.push(e.text)

    return { text: e.text }
  })

  return { files, submitted, clock }
}

test('a question is mirrored, and an inbox answer answers it once', async ($, on) => {
  const { files, submitted, clock } = setup(on)
  await $.session.start({ cwd: '/w/proj', surface: 'terminal', isInteractive: true })

  await $.tool.call({ tool: 'mcp__ask-todo__ask', question: '今日流す？', choices: ['はい', 'いいえ'] } as any)
  const mirrored = JSON.parse(files.get('/h/.cache/ask-todo/sessions/sid-1.json') ?? '{}')
  expect(mirrored.version).toBe(1)
  expect(mirrored.rexSessionId).toBe('session:rx1')
  expect(mirrored.items[0].id).toBe('q1')
  expect(mirrored.items[0].isDone).toBe(false)

  files.set('/h/.cache/ask-todo/inbox/sid-1/1-a.json', JSON.stringify({ version: 1, action: 'answer', itemId: 'q1', value: 'いいえ' }))
  files.set('/h/.cache/ask-todo/inbox/sid-1/2-b.json', JSON.stringify({ version: 1, action: 'answer', itemId: 'q1', value: 'はい' }))
  await clock.advance(2_000)

  expect(submitted).toEqual(['確認 q1「今日流す？」への回答: いいえ'])
  expect(files.has('/h/.cache/ask-todo/inbox/sid-1/1-a.json')).toBe(false)
  expect(files.has('/h/.cache/ask-todo/inbox/sid-1/2-b.json')).toBe(false)
  const after = JSON.parse(files.get('/h/.cache/ask-todo/sessions/sid-1.json') ?? '{}')
  expect(after.items[0].isDone).toBe(true)
  expect(after.items[0].answer).toBe('いいえ')
})

test('inside herdr the session file carries the pane id', async ($, on) => {
  const { files } = setup(on, { HERDR_PANE_ID: 'w3:p2' })
  await $.session.start({ cwd: '/w/proj', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'mcp__ask-todo__todo', action: 'add', text: 'x' } as any)
  expect(JSON.parse(files.get('/h/.cache/ask-todo/sessions/sid-1.json') ?? '{}').herdrPaneId).toBe('w3:p2')
})

test('outside herdr the session file has no pane id', async ($, on) => {
  const { files } = setup(on)
  await $.session.start({ cwd: '/w/proj', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'mcp__ask-todo__todo', action: 'add', text: 'x' } as any)
  expect('herdrPaneId' in JSON.parse(files.get('/h/.cache/ask-todo/sessions/sid-1.json') ?? '{}')).toBe(false)
})
