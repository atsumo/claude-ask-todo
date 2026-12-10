# ask-todo hub protocol (v1)

ask-todo (the Claude Code mod) and ask-todo-hub (the Rex panel) share state only through files.
The mod owns every question and TODO; the hub only reads them and drops requests in an inbox.

Root directory: `$ASK_TODO_DIR`, default `~/.cache/ask-todo`.

## sessions/<sessionId>.json

Written by each Claude Code session's mod, whole, after every change to its items and at least
every 30 seconds as a heartbeat. Written to `<sessionId>.json.tmp` and renamed into place.
Removed when the session ends.

```json
{
  "version": 1,
  "sessionId": "f3c1…",          // Claude Code session id
  "rexSessionId": "session:01a1…", // REX_SESSION, when the session runs in Rex
  "rexBlockId": "block:01a1…",     // REX_BLOCK, the pane Claude runs in
  "herdrPaneId": "w3:p2",          // HERDR_PANE_ID, when the session runs in herdr
  "label": "progos-exam",          // Rex session label, else the cwd's base name
  "cwd": "/Users/me/project",
  "updatedAt": 1796608534000,      // ms since epoch
  "notePaths": ["/Users/me/.cache/ask-todo/notes/f3c1…/mfx2k1-0a9z.md"], // every note the session holds, done TODOs included
  "items": [
    {
      "id": "q2",
      "kind": "question",          // "question" | "todo"
      "text": "…",
      "context": "…",              // optional
      "recommended": "…",          // optional
      "choices": ["A", "B"],       // optional, questions only
      "answer": "A",               // set once answered
      "notePath": "/Users/me/.cache/ask-todo/notes/f3c1…/mfx2k1-0a9z.md", // optional, todos only: the markdown note
      "isDone": false,
      "createdAt": 1796608500000   // optional, ms
    }
  ]
}
```

- A file whose `updatedAt` is more than 120 seconds old belongs to a session that is gone (it
  crashed or was killed): the hub hides it.
- A file with an unknown `version` is skipped.
- `notePath` is fixed when the note is first made and does not follow a `/clear`'s new session
  id. The file outlives the item; the mod sweeps notes untouched for 30 days that no live
  session file points at (through an item's `notePath` or the file's `notePaths`), nor any
  `keep/*.json`.

## keep/<sessionId>.json

Written only by a session with the hub off (`ASK_TODO_HUB=0`), which writes no `sessions/` file.
It names that session's notes so another session's 30-day sweep keeps them; the hub does not
read it. Written as `.tmp` then renamed, removed at session end or once the session holds no note.

```json
{ "version": 1, "sessionId": "f3c1…", "updatedAt": 1796608534000, "notePaths": ["/Users/me/.cache/ask-todo/notes/f3c1…/mfx2k1-0a9z.md"] }
```

## inbox/<sessionId>/<ms>-<rand>.json

Written by the hub, read and then deleted by the mod of that session (it polls about every 2 s).
Written as `<name>.tmp` and renamed to `<name>.json`; readers ignore anything not ending in `.json`.

```json
{ "version": 1, "action": "answer", "itemId": "q2", "value": "A", "from": "hub", "at": 1796608540000 }
{ "version": 1, "action": "done",   "itemId": "t1", "from": "hub", "at": 1796608540000 }
```

- `from` names the writer: `hub` (the Rex panel) or `orchestrator` (the orchestrator mod). The mod
  treats both alike.

- `answer`: the mod answers the question exactly as a press in its own pane does (marks it done,
  then submits the answer as the session's next prompt). If the question is already done, the
  request is dropped: the first answer wins.
- `done`: the mod marks the TODO done.
- The hub sees the result only through the next `sessions/<sessionId>.json`; until then it may show
  the request as sent.
