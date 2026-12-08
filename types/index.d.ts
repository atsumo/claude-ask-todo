export type Item = {
  id: string
  kind: 'question' | 'todo'
  text: string
  note?: string
  context?: string
  recommended?: string
  choices?: string[]
  answer?: string
  isDone: boolean
  createdAt?: number
}

export type ResourceKind = 'artifact' | 'write' | 'edit' | 'fetch' | 'search' | 'read'

export type Resource = {
  kind: ResourceKind
  target: string
  label: string
  at: number
  source?: string
  preview?: string
  previewAt?: number
}

declare module 'claude-code' {
  interface PluginState {
    'ask-todo': {
      items: Shaped<Item[]>
      resources: Shaped<Resource[]>
      showAllRefs: boolean
      previewOpen: string | null
      isAdding: boolean
      noteOpen: string | null
    }
  }
}
