// Pure helpers for TODO notes: each note is a markdown file under <root>/notes/<sessionId>/.

// A note's file name. Not the TODO's id: t1 is reused after a remove, a note id never is.
export const newNoteId = (now: number, rand: () => number) =>
  `${now.toString(36)}-${Math.floor(rand() * 36 ** 4)
    .toString(36)
    .padStart(4, '0')}`

export const notePathFor = (root: string, sessionId: string, noteId: string) =>
  `${root}/notes/${sessionId}/${noteId}.md`

// The first line with something in it, less its heading marks and list bullet.
export const firstLine = (md: string) => {
  for (const line of md.split('\n')) {
    const text = line
      .trim()
      .replace(/^#+\s*/, '')
      .replace(/^(?:[-*+]|\d+[.)])\s+/, '')
      .trim()
    if (text) return text
  }

  return ''
}

// The command that opens a note: the noteOpener option split on spaces, with {path} put in
// (or the path added last), else the OS's own opener.
export const openerArgv = (opener: string, path: string, platform: string) => {
  const words = opener.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return platform === 'darwin' ? ['/usr/bin/open', path] : ['xdg-open', path]
  if (!words.some(w => w.includes('{path}'))) return [...words, path]

  return words.map(w => w.split('{path}').join(path))
}

export const appendNote = (current: string, add: string) =>
  current.trim() ? `${current.trimEnd()}\n\n${add.trim()}\n` : add

// One sh word: the text in single quotes, each ' in it closed, escaped and reopened.
export const shellQuote = (text: string) => `'${text.split("'").join("'\\''")}'`
