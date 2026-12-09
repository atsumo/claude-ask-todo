import { expect, test } from 'claude-code/testing'
import { appendNote, firstLine, newNoteId, notePathFor, openerArgv, shellQuote } from './notes'

test('note helpers', async () => {
  expect(newNoteId(0, () => 0)).not.toBe(newNoteId(0, () => 0.5))
  expect(notePathFor('/h/.cache/ask-todo', 's1', 'n1')).toBe('/h/.cache/ask-todo/notes/s1/n1.md')
  expect(firstLine('\n# 背景\n\n- スレを読む\n')).toBe('背景')
  expect(firstLine('#\n\n  \n')).toBe('')
  expect(firstLine('1. 懸念を書く')).toBe('懸念を書く')
  expect(openerArgv('', '/a b.md', 'darwin')).toEqual(['/usr/bin/open', '/a b.md'])
  expect(openerArgv('', '/a.md', 'linux')).toEqual(['xdg-open', '/a.md'])
  expect(openerArgv('code -r {path}', '/a.md', 'darwin')).toEqual(['code', '-r', '/a.md'])
  expect(openerArgv('zed', '/a.md', 'darwin')).toEqual(['zed', '/a.md'])
  expect(appendNote('', '追記')).toBe('追記')
  expect(appendNote('元\n\n', '追記')).toBe('元\n\n追記\n')
})

test('shellQuote wraps a path in single quotes for sh', async () => {
  expect(shellQuote('/a b.md')).toBe("'/a b.md'")
  expect(shellQuote("/it's.md")).toBe("'/it'\\''s.md'")
})
