export type Item = {
  id: string
  kind: 'question' | 'todo'
  text: string
  context?: string
  recommended?: string
  choices?: string[]
  answer?: string
  isDone: boolean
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
    }
  }
}
