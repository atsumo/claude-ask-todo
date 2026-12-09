/** One item of a session file (docs/protocol.md), as the orchestrator reads it. */
export type Item = {
  id: string
  kind: 'question' | 'todo'
  text: string
  recommended?: string
  choices?: string[]
  notePath?: string
  isDone: boolean
}

/** One live session that waits on the person: its open questions and TODOs. */
export type Row = {
  sid: string
  label: string
  isOwn: boolean
  herdrPaneId?: string
  updatedAt: number
  questions: Item[]
  todos: Item[]
}

declare module 'claude-code' {
  interface PluginState {
    orchestrator: {
      /** What the last read of sessions/*.json found. */
      rows: Shaped<Row[]>
      /** `<sid>/<itemId>` → when its request went to the inbox. */
      sent: Shaped<Record<string, number>>
    }
  }
}
