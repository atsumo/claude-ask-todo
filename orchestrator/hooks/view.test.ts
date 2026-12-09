import { expect, test } from 'claude-code/testing'
import { board, fit, inboxRequest, parseSession, splitLinks } from './view'

const NOW = 10_000_000
const file = (over: Record<string, unknown>) =>
  JSON.stringify({ version: 1, sessionId: 's1', cwd: '/w/a', updatedAt: NOW - 1_000, items: [], ...over })

test('a session file is read only at version 1 and when whole', async () => {
  expect(parseSession(file({}))?.sessionId).toBe('s1')
  expect(parseSession(file({ version: 2 }))).toBeUndefined()
  expect(parseSession('{"version":1,')).toBeUndefined()
  expect(parseSession(file({ items: 'x' }))).toBeUndefined()
  expect(parseSession('null')).toBeUndefined()
})

test('the board lists open items of live sessions, those with questions first, then newest', async () => {
  const sessions = [
    parseSession(file({ sessionId: 'old', updatedAt: NOW - 121_000, items: [{ id: 't1', kind: 'todo', text: 'stale', isDone: false }] })),
    parseSession(file({ sessionId: 'idle', items: [{ id: 't1', kind: 'todo', text: 'done one', isDone: true }] })),
    parseSession(file({ sessionId: 'todo', label: 'tl', updatedAt: NOW - 500, items: [{ id: 't1', kind: 'todo', text: 'do it', isDone: false }] })),
    parseSession(file({
      sessionId: 'ask',
      cwd: '/w/proj-b',
      updatedAt: NOW - 5_000,
      herdrPaneId: 'w1:p2',
      items: [
        { id: 'q1', kind: 'question', text: 'done q', isDone: true, answer: 'A' },
        { id: 't2', kind: 'todo', text: 'later', isDone: false },
        { id: 'q2', kind: 'question', text: 'ok?', choices: ['A', 'B'], isDone: false },
      ],
    })),
  ].filter(s => s !== undefined)

  const rows = board(sessions, NOW, 'todo')
  expect(rows.map(r => r.sid)).toEqual(['ask', 'todo'])
  expect(rows[0]!.label).toBe('proj-b')
  expect(rows[0]!.herdrPaneId).toBe('w1:p2')
  expect(rows[0]!.questions.map(q => q.id)).toEqual(['q2'])
  expect(rows[0]!.todos.map(t => t.id)).toEqual(['t2'])
  expect(rows[1]!.label).toBe('tl')
  expect(rows[1]!.isOwn).toBe(true)
})

test('an inbox request follows the protocol', async () => {
  expect(inboxRequest({ action: 'answer', itemId: 'q2', value: 'A' }, 5)).toEqual({
    version: 1, action: 'answer', itemId: 'q2', value: 'A', from: 'orchestrator', at: 5,
  })
  expect(inboxRequest({ action: 'done', itemId: 't1' }, 5)).toEqual({
    version: 1, action: 'done', itemId: 't1', from: 'orchestrator', at: 5,
  })
})

test('text helpers fit wide characters and split links', async () => {
  expect(fit('あいうえお', 6)).toBe('あい…')
  expect(fit('abc', 6)).toBe('abc')
  expect(splitLinks('見る https://github.com/a/b 今日')).toEqual({ title: '見る 今日', urls: ['https://github.com/a/b'] })
})
