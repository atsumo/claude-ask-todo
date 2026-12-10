# ask-todo

A Claude Code mod that keeps Claude's questions for you and your TODOs beside the chat, so Claude can keep working while it waits for your answer.

Claude Code の会話の横に「確認・TODO」ペインを出す Mod です。Claude はあなたにしか決められない確認をペインに出し、回答を待たずに作業を続けます。あなたはボタンか数字キーで答え、答えは次のターンとして Claude に届きます。

![ask-todo: a question with numbered choices in the band above the prompt, and the pane with ASK, TODO, MADE and SEEN beside the chat](docs/screenshot.png)

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install ask-todo --marketplace atsumo/claude-ask-todo
```

Answer `y` to add the marketplace, then pick a scope (user scope makes it work in every session).

From a shell:

```
claude plugin install ask-todo --marketplace atsumo/claude-ask-todo
```

## What you get

- **Pane** (`/board`): sections ASK, TODO, MADE, SEEN and DONE.
  - **ASK**: questions Claude sent, each with its choices, a recommendation, and a free-answer field.
  - **TODO**: things you need to do yourself, with a progress bar. Click to check off, or add your own.
  - **MADE**: artifacts Claude published and files it wrote. HTML files and artifacts get an image preview.
  - **SEEN**: files Claude read, pages it fetched and searches it ran.
- **Band above the prompt**: the oldest open question with numbered choices. With the prompt empty, press `1`–`4` to answer without leaving the prompt. With only TODOs open, one line of counts. Nothing when there is nothing to show.
- **Tools for Claude**: `mcp__ask-todo__ask` (a question with choices) and `mcp__ask-todo__todo` (add / done / remove / list / note).
- **Skill** `ask-todo`: when Claude should use the pane, and that it should keep working instead of waiting.

MADE and SEEN are recorded by the mod itself from Claude's tool calls; Claude does not have to report them.

## Optional tools

- [terminal-browser](https://terminal-browser.com/): clicking a MADE or SEEN row opens it in a split beside the chat. Without it, the click shows a notice.
- [agent-browser](https://github.com/vercel-labs/agent-browser): takes the headless screenshots for previews. Without it, rows show no preview.

Both are looked up on your `PATH`.

## Notes

- Questions and TODOs belong to one session: a new session starts with an empty pane.
- Previews are cached in `~/.cache/ask-todo/previews/`.
- **TODO notes** are markdown files, one per TODO, in `$ASK_TODO_DIR/notes/<sessionId>/` (default `~/.cache/ask-todo`). The pane shows none of a note's text; **開く** opens the file and **＋メモ** makes an empty one. Claude's `note` action appends to it (`mode: "replace"` replaces it), and `list` gives each note's path, so you and Claude can both edit it. A note outlives its TODO; one untouched for 30 days that no running session points at is removed when a session starts. The `noteOpener` setting picks the command that opens a note: empty uses the OS's own (`open` on macOS, `xdg-open` on Linux), `{path}` is replaced by the file's path, else the path goes last (`code {path}`, `zed`). `pane` opens the note in a TUI editor in a herdr split to the right, which closes with the editor; the editor is the `noteEditor` setting, else `$EDITOR`, else `nano`. Outside herdr, or when the split fails, `pane` falls back to the OS's opener.
- Image previews need a terminal that draws images (kitty, Ghostty, iTerm2 and others). Elsewhere the row shows its text instead.
- To make Claude use the pane every time, add a line like this to your `CLAUDE.md`: "Ask me decisions only I can make with the ask-todo pane, and keep working while you wait."

## orchestrator: every session in one pane

A second mod in this repository. `/orchestrator` opens the pane 全セッション: each running session that waits on you, with its unanswered questions (choice buttons) and undone TODOs (完了, link buttons, 開く for a note). A press goes to that session, which answers or completes it as its own pane would. Inside [herdr](https://herdr.dev), 移動 brings the session's pane forward. It needs ask-todo in each session; it reads the sessions only while its pane is open.

```
/plugin install orchestrator --marketplace atsumo/claude-ask-todo
```

Its `noteOpener` and `noteEditor` settings work as ask-todo's. A free answer is given in the session itself.

## Development

```
claude plugin test .              # ask-todo (hooks/*.test.*)
claude plugin test orchestrator   # orchestrator
```

`claude plugin test .` also picks up `orchestrator/hooks/*.test.*` and runs them against ask-todo, where they fail: read its `hooks/` results only.

## License

MIT
