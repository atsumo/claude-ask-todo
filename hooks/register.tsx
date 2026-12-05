import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Item, Resource, ResourceKind } from '../types'

const PANE = 'ask-todo'
const TITLE = '確認・TODO'
const BROWSER = ['/usr/bin/env', 'terminal-browser']
const REFS_SHOWN = 5

const items = atom({ plugin: 'ask-todo', key: 'items' } as const, [], {
  shape: 'items-1',
})
const resources = atom({ plugin: 'ask-todo', key: 'resources' } as const, [], {
  shape: 'resources-1',
})
const showAllRefs = atom({ plugin: 'ask-todo', key: 'showAllRefs' } as const, false)
const previewOpen = atom({ plugin: 'ask-todo', key: 'previewOpen' } as const, null as string | null)

const AGENT_BROWSER = ['/usr/bin/env', 'agent-browser']
const SHOT = { width: 1000, height: 640 }

const hash = (text: string) => {
  let h = 5381
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0

  return (h >>> 0).toString(36)
}

const isHtml = (path: string) => /\.html?$/i.test(path)

const MARK: Record<ResourceKind, string> = {
  artifact: '◆',
  write: '✎',
  edit: '✎',
  fetch: '↗',
  search: '⌕',
  read: '▤',
}
const KIND_LABEL: Record<ResourceKind, string> = {
  artifact: 'artifact',
  write: 'new',
  edit: 'edit',
  fetch: 'web',
  search: 'search',
  read: 'read',
}
const OUTPUTS: ResourceKind[] = ['artifact', 'write', 'edit']

const nextId = (list: Item[], prefix: 'q' | 't') => {
  const nums = list
    .filter(one => one.id.startsWith(prefix))
    .map(one => Number(one.id.slice(1)) || 0)

  return `${prefix}${Math.max(0, ...nums) + 1}`
}

const summary = (list: Item[]) => {
  const open = list.filter(one => !one.isDone)
  if (open.length === 0) return '未解決の確認・TODO はありません。'

  return open
    .map(one =>
      one.kind === 'question'
        ? `[${one.id}] 確認: ${one.text}`
        : `[${one.id}] TODO: ${one.text}`,
    )
    .join('\n')
}

const shortPath = (path: string, cwd: string) => {
  const home = path.replace(/^\/Users\/[^/]+/, '~')
  if (cwd && path.startsWith(`${cwd}/`)) return path.slice(cwd.length + 1)

  return home.split('/').slice(-2).join('/')
}

const fit = (text: string, width: number) =>
  text.length <= width ? text : `${text.slice(0, Math.max(1, width - 1))}…`

const openTarget = (target: string) => {
  if (/^https?:\/\//.test(target)) return target
  if (target.startsWith('/')) return `file://${target}`

  return `https://www.google.com/search?q=${encodeURIComponent(target)}`
}

let cacheDir = ''
let queue: Promise<unknown> = Promise.resolve()
const pngCache = new Map<string, string>()

async function answerQuestion($: EngineInterface, q: Item, value: string) {
  const text = value.trim()
  if (!text) return
  await update($, items, now =>
    now.map(one => (one.id === q.id ? { ...one, isDone: true, answer: text } : one)),
  )
  // The submit waits for the session to be idle, which can outlast a press's 10s budget.
  void $.prompt.submit({
    text: `確認 ${q.id}「${q.text}」への回答: ${text}`,
    consent: '確認に回答した',
  })
}

// Captures run one at a time in a headless agent-browser session, outside any hook's budget.
function capture($: EngineInterface, target: string, source: string) {
  queue = queue
    .then(async () => {
      if (!cacheDir) return
      const png = `${cacheDir}/${hash(target)}.png`
      await $.process.run(['mkdir', '-p', cacheDir])
      await $.process.run([...AGENT_BROWSER, '--session', 'ask-todo-preview', 'set', 'viewport', String(SHOT.width), String(SHOT.height)])
      const opened = await $.process.run([...AGENT_BROWSER, '--session', 'ask-todo-preview', 'open', source])
      if (opened.exitCode !== 0) return
      const shot = await $.process.run([...AGENT_BROWSER, '--session', 'ask-todo-preview', 'screenshot', png])
      if (shot.exitCode !== 0) return
      await update($, resources, list =>
        list.map(one => (one.target === target ? { ...one, preview: png, previewAt: Date.now() } : one)),
      )
      await update($, previewOpen, () => target)
    })
    .catch(() => undefined)
}

export const register: Register = on => {
  let cwd = ''
  on('session.start', async ($, e, next) => {
    cwd = e.cwd
    const home = await $.process.run(['printenv', 'HOME']).catch(() => undefined)
    if (home?.exitCode === 0 && home.stdout.trim()) cacheDir = `${home.stdout.trim()}/.cache/ask-todo/previews`
    await $.command.register({
      name: 'board',
      description: '確認・TODO ペインを開く',
    })
    await $.tool.register({
      name: 'ask',
      title: '確認をペインに出す',
      isDeferred: false,
      description:
        'ユーザーにしか決められない確認ごとを、会話の横の「確認・TODO」ペインに出す。' +
        '選択肢を渡すとボタンになり、ユーザーが押すと回答が次のユーザーターンとして届く。' +
        '呼んだ後は回答を待たずに、確認に依存しない作業を続けること。' +
        '同じ確認をチャット本文や AskUserQuestion で重ねて聞かないこと。',
      inputSchema: {
        type: 'object',
        properties: {
          question: { type: 'string', description: '一文で答えられる問い' },
          choices: {
            type: 'array',
            items: { type: 'string' },
            description:
              '2〜4個の選択肢。各20文字以内の短いラベルにし、自然な順に並べる。詳しい説明は context に書く。「その他」の自由回答欄は常に付く',
          },
          context: {
            type: 'string',
            description: '判断に要る背景を1〜2行。推奨はここではなく recommended に書く',
          },
          recommended: {
            type: 'string',
            description: '推奨する選択肢のラベル（choices のどれかと同じ文字列）と、短い理由。例: 「D。1行に収まるため」',
          },
        },
        required: ['question'],
      },
    })
    await $.tool.register({
      name: 'todo',
      title: 'TODO ペインを更新',
      isDeferred: false,
      description:
        '「確認・TODO」ペインの項目を操作する。' +
        'add: ユーザーがやる必要のある作業（手動ログイン、レビュー、外部への連絡など）や、後回しにした作業を追加。' +
        'done: id の TODO を完了、または確認を取り下げる。remove: id を削除。list: 未解決の一覧を返す。',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['add', 'done', 'remove', 'list'] },
          text: { type: 'string', description: 'add のときの内容' },
          id: { type: 'string', description: 'done / remove の対象 (q1, t2 など)' },
        },
        required: ['action'],
      },
    })

    return next(e)
  })

  on('command.run', { command: 'board' }, async $ => {
    await $.ui.open({ id: PANE, title: TITLE })

    return { text: `${TITLE} ペインを開きました。` }
  })

  on('tool.call', async ($, e, next) => {
    if (e.tool.startsWith('mcp__ask-todo__')) return next(e)
    const ran = await next(e)
    if ('deny' in ran && ran.deny) return ran
    if (ran.isError) return ran

    const input = e as unknown as Record<string, unknown>
    const str = (key: string) => (typeof input[key] === 'string' ? (input[key] as string) : '')
    let found: Omit<Resource, 'at'> | undefined

    if (e.tool === 'Read' && str('file_path')) {
      found = { kind: 'read', target: str('file_path'), label: shortPath(str('file_path'), cwd) }
    } else if (e.tool === 'Write' && str('file_path')) {
      found = { kind: 'write', target: str('file_path'), label: shortPath(str('file_path'), cwd) }
    } else if ((e.tool === 'Edit' || e.tool === 'NotebookEdit') && (str('file_path') || str('notebook_path'))) {
      const path = str('file_path') || str('notebook_path')
      found = { kind: 'edit', target: path, label: shortPath(path, cwd) }
    } else if (e.tool === 'WebFetch' && str('url')) {
      found = { kind: 'fetch', target: str('url'), label: str('url').replace(/^https?:\/\//, '') }
    } else if (e.tool === 'WebSearch' && str('query')) {
      found = { kind: 'search', target: str('query'), label: `"${str('query')}"` }
    } else if (/^mcp__claude-artifacts__(publish_version|publish_files|edit_version)$/.test(e.tool)) {
      const url = JSON.stringify(ran).match(/https:\/\/claude\.ai\/[^\s"\\)]+/)?.[0]
      if (url) found = { kind: 'artifact', target: url, label: str('title') || url.replace(/^https:\/\//, '') }
    }

    let source: string | undefined
    if (found && (found.kind === 'write' || found.kind === 'edit') && isHtml(found.target)) {
      source = `file://${found.target}`
    } else if (found?.kind === 'artifact') {
      const files = Array.isArray(input.files) ? (input.files as { as?: string; path?: string }[]) : []
      const index = files.find(f => f.as === 'index.html')?.path
      if (index) {
        source = `file://${index}`
      } else if (str('content') && cacheDir) {
        const html = `${cacheDir}/${hash(found.target)}.html`
        await $.process.run(['mkdir', '-p', cacheDir])
        await $.fs.write(html, str('content'))
        source = `file://${html}`
      }
    }

    if (found) {
      const entry: Resource = { ...found, at: Date.now(), ...(source ? { source } : {}) }
      await update($, resources, list => {
        const prev = list.find(one => one.target === entry.target)
        const kind =
          prev && OUTPUTS.includes(prev.kind) && !OUTPUTS.includes(entry.kind) ? prev.kind : entry.kind
        const label = prev?.kind === 'artifact' && entry.kind === 'artifact' && !str('title') ? prev.label : entry.label

        const keep = prev?.preview ? { preview: prev.preview, previewAt: prev.previewAt } : {}
        const src = entry.source ?? prev?.source

        return [
          ...list.filter(one => one.target !== entry.target),
          { ...keep, ...entry, kind, label, ...(src ? { source: src } : {}) },
        ].slice(-200)
      })
      if (source) capture($, entry.target, source)
    }

    return ran
  })

  on('tool.call', { tool: 'mcp__ask-todo__ask' }, async ($, e) => {
    const input = e as unknown as { question?: string; choices?: string[]; context?: string; recommended?: string }
    if (!input.question) return { deny: 'question が必要です' }
    let id = ''
    await update($, items, list => {
      id = nextId(list, 'q')

      return [
        ...list,
        {
          id,
          kind: 'question' as const,
          text: input.question!,
          context: input.context,
          recommended: input.recommended,
          choices: (input.choices ?? []).slice(0, 4),
          isDone: false,
        },
      ]
    })
    void $.ui.open({ id: PANE, title: TITLE })
    void $.ui.toast(`確認が1件あります: ${input.question}`)

    return {
      result: `ペインに確認 ${id} を出しました。回答はユーザーのボタン操作で次のターンに届きます。待たずに作業を続けてください。`,
    }
  })

  on('tool.call', { tool: 'mcp__ask-todo__todo' }, async ($, e) => {
    const input = e as unknown as { action?: string; text?: string; id?: string }
    const list = await read($, items)
    if (input.action === 'add') {
      if (!input.text) return { deny: 'add には text が必要です' }
      const id = nextId(list, 't')
      await update($, items, now => [
        ...now,
        { id, kind: 'todo' as const, text: input.text!, isDone: false },
      ])
      void $.ui.open({ id: PANE, title: TITLE })

      return { result: `TODO ${id} を追加しました。\n${summary(await read($, items))}` }
    }
    if (input.action === 'done' || input.action === 'remove') {
      if (!list.some(one => one.id === input.id)) {
        return { deny: `id ${input.id} は見つかりません。\n${summary(list)}` }
      }
      await update($, items, now =>
        input.action === 'remove'
          ? now.filter(one => one.id !== input.id)
          : now.map(one => (one.id === input.id ? { ...one, isDone: true } : one)),
      )

      return { result: `${input.id} を${input.action === 'remove' ? '削除' : '完了'}しました。\n${summary(await read($, items))}` }
    }

    return { result: summary(list) }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const list = await read($, items)
    const refsAll = await read($, resources)
    const q = list.find(one => one.kind === 'question' && !one.isDone)
    const openAsks = list.filter(one => one.kind === 'question' && !one.isDone).length
    const todos = list.filter(one => one.kind === 'todo')
    const openTodos = todos.filter(t => !t.isDone).length
    if (!q && openTodos === 0) return next(e)

    const { Box, Text, Button } = $.ui.resolve(e)
    const cols = Math.max(20, e.props.bodyColumns)
    const made = refsAll.filter(r => OUTPUTS.includes(r.kind)).length
    const seen = refsAll.length - made
    const board = (
      <Button
        key="band-board"
        plain
        dimColor
        label="board"
        onPress={() => $.ui.open({ id: PANE, title: TITLE })}
      />
    )
    const counts = (
      <Text dimColor>
        {`ASK ${openAsks} · TODO ${todos.length - openTodos}/${todos.length} · MADE ${made} · SEEN ${seen}  `}
      </Text>
    )

    if (!q) {
      return (
        <Box flexDirection="row">
          <Text color="blue">┃ </Text>
          {counts}
          {board}
        </Box>
      )
    }

    const choices = (q.choices ?? []).slice(0, 4)

    return (
      <Box flexDirection="column">
        <Text wrap="truncate-end">
          <Text color="yellow">┃ ASK </Text>
          <Text color="yellow" bold>{q.id} </Text>
          <Text bold>{fit(q.text, cols - 12)}</Text>
          {openAsks > 1 && <Text dimColor>{`  +${openAsks - 1}`}</Text>}
        </Text>
        <Box flexDirection="row" flexWrap="wrap" columnGap={2}>
          <Text color="yellow">┃</Text>
          {choices.map((c, i) => (
            <Button
              key={`band-c${i}`}
              label={`${i + 1} ${fit(c, 24)}`}
              hotkey={String(i + 1)}
              onPress={() => answerQuestion($, q, c)}
            />
          ))}
          {q.recommended && <Text color="green">{`rec ${fit(q.recommended, 20)}`}</Text>}
          {board}
        </Box>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Input, Progress, Image } = $.ui.resolve(e)
    const list = await read($, items)
    const refsAll = await read($, resources)
    const isAllRefs = await read($, showAllRefs)
    const width = Math.max(20, (e.props.bodyColumns ?? 48) - 14)

    const questions = list.filter(one => one.kind === 'question' && !one.isDone)
    const todos = list.filter(one => one.kind === 'todo')
    const todoOrder = [...todos.filter(t => !t.isDone), ...todos.filter(t => t.isDone)]
    const doneCount = todos.filter(t => t.isDone).length
    const answered = list.filter(one => one.kind === 'question' && one.isDone).slice(-3)
    const outputs = refsAll.filter(r => OUTPUTS.includes(r.kind)).reverse()
    const refs = refsAll.filter(r => !OUTPUTS.includes(r.kind)).reverse()
    const refsShown = isAllRefs ? refs : refs.slice(0, REFS_SHOWN)

    const answer = (q: Item, value: string) => answerQuestion($, q, value)

    const toggle = (t: Item) =>
      update($, items, now =>
        now.map(one => (one.id === t.id ? { ...one, isDone: !one.isDone } : one)),
      )

    // ui.press has a 10s budget and terminal-browser can take longer, so the press returns at once.
    const open = (r: Resource) => {
      const url = openTarget(r.target)
      void $.process
        .run([...BROWSER, 'new-tab', url])
        .then(({ exitCode, stdout, stderr }) => {
          if (exitCode === 0) return undefined
          const key = `${stdout}\n${stderr}`.match(/^\s+(\d+-\d+)\s/m)?.[1]

          return key
            ? $.process.run([...BROWSER, 'new-tab', '--browser', key, url])
            : $.process.run([...BROWSER, 'open', url, '--split', 'right'])
        })
        .then(result => {
          if (result && result.exitCode !== 0) void $.ui.toast(`terminal-browser で開けませんでした: ${r.target}`)
        })
        .catch(() => $.ui.toast(`terminal-browser で開けませんでした: ${r.target}`))
    }

    const heading = (color: string, text: string) => (
      <Text>
        <Text color={color}>┃ </Text>
        <Text bold>{text}</Text>
      </Text>
    )

    const opened = await read($, previewOpen)
    const shown = outputs.find(r => r.target === opened && r.preview)
    let shownPng: string | undefined
    if (shown?.preview) {
      const cacheKey = `${shown.preview}@${shown.previewAt ?? 0}`
      shownPng = pngCache.get(cacheKey)
      if (!shownPng) {
        const file = await $.fs.read(shown.preview, { as: 'bytes' }).catch(() => undefined)
        if (file?.base64 && file.base64.startsWith('iVBORw0KGgoAAAANSUhEUg')) {
          shownPng = file.base64
          pngCache.set(cacheKey, file.base64)
        }
      }
    }
    const imgColumns = Math.max(20, Math.min((e.props.bodyColumns ?? 48) - 4, 72))
    const imgRows = Math.max(6, Math.round((imgColumns * SHOT.height) / SHOT.width / 2.1))

    const resourceRow = (r: Resource) => (
      <Box key={`r-${r.target}`} flexDirection="column">
        <Box flexDirection="row" justifyContent="space-between">
          <Box flexDirection="row">
            {r.preview || r.source ? (
              <Button
                key={`pv-${r.target}`}
                plain
                dimColor
                label={shown?.target === r.target ? '▾' : '▸'}
                onPress={() =>
                  r.preview
                    ? update($, previewOpen, v => (v === r.target ? null : r.target))
                    : r.source && capture($, r.target, r.source)
                }
              />
            ) : (
              <Text> </Text>
            )}
            <Button
              key={`open-${r.target}`}
              plain
              label={` ${MARK[r.kind]} ${fit(r.label, width - 2)}`}
              onPress={() => open(r)}
            />
          </Box>
          <Text dimColor> {KIND_LABEL[r.kind]}</Text>
        </Box>
        {shown?.target === r.target && shownPng && (
          <Box flexDirection="column" marginLeft={2} marginY={1}>
            <Image
              key={`img-${r.target}`}
              source={{ png: shownPng }}
              columns={imgColumns}
              rows={imgRows}
              alt={`${r.label} のプレビュー`}
            />
            <Button
              key={`re-${r.target}`}
              plain
              dimColor
              label="↻ 撮り直す"
              onPress={() => r.source && capture($, r.target, r.source)}
            />
          </Box>
        )}
      </Box>
    )

    return (
      <Box flexDirection="column" gap={1} paddingX={1}>
        <Box flexDirection="column">
          {heading('yellow', `ASK ${questions.length}`)}
          {questions.length === 0 && <Text dimColor>  待っている確認はありません。</Text>}
          {questions.map(q => (
            <Box
              key={q.id}
              flexDirection="column"
              borderStyle="round"
              borderColor="yellow"
              paddingX={1}
              marginTop={1}
            >
              <Text>
                <Text color="yellow" bold>{q.id} </Text>
                <Text bold>{q.text}</Text>
              </Text>
              {q.context && <Text dimColor>{q.context}</Text>}
              {(q.choices ?? []).length > 0 && (
                <Box flexDirection="column" marginTop={1}>
                  {(q.choices ?? []).map((c, i) => (
                    <Button
                      key={`${q.id}-c${i}`}
                      plain
                      label={`${q.id === questions[0]?.id ? `${i + 1}` : '·'}  ${c}`}
                      onPress={() => answer(q, c)}
                    />
                  ))}
                </Box>
              )}
              {q.recommended && (
                <Text>
                  <Text color="green">推奨 </Text>
                  <Text>{q.recommended}</Text>
                </Text>
              )}
              <Box marginTop={1}>
                <Input
                  key={`${q.id}-free`}
                  label="その他"
                  placeholder="ここに入力して Enter"
                  submitLabel="送信"
                  onSubmit={value => answer(q, value)}
                />
              </Box>
              {q.id === questions[0]?.id && (q.choices ?? []).length > 0 && (
                <Text dimColor>入力欄が空なら、数字キーで入力欄の上の帯から回答できます</Text>
              )}
            </Box>
          ))}
        </Box>

        <Box flexDirection="column">
          {heading('blue', 'TODO')}
          {todos.length > 0 && (
            <Progress
              label="完了"
              value={doneCount}
              max={todos.length}
              valueText={`${doneCount}/${todos.length}`}
              color="blue"
            />
          )}
          {todos.length === 0 && <Text dimColor>  TODO はありません。</Text>}
          {todoOrder.map(t => (
            <Button
              key={t.id}
              plain
              dimColor={t.isDone}
              label={`${t.isDone ? '[x]' : '[ ]'} ${t.id}  ${fit(t.text, width)}`}
              onPress={() => toggle(t)}
            />
          ))}
          <Input
            key="todo-add"
            placeholder="TODO を追加"
            submitLabel="追加"
            onSubmit={value =>
              value.trim() &&
              update($, items, now => [
                ...now,
                { id: nextId(now, 't'), kind: 'todo' as const, text: value.trim(), isDone: false },
              ])
            }
          />
          {doneCount > 0 && (
            <Button
              key="todo-clear"
              plain
              dimColor
              label="完了済みを消す"
              onPress={() => update($, items, now => now.filter(one => !(one.kind === 'todo' && one.isDone)))}
            />
          )}
        </Box>

        <Box flexDirection="column">
          {heading('green', `MADE ${outputs.length}`)}
          {outputs.length === 0 && <Text dimColor>  まだありません。</Text>}
          {outputs.map(resourceRow)}
        </Box>

        <Box flexDirection="column">
          {heading('gray', `SEEN ${refs.length}`)}
          {refs.length === 0 && <Text dimColor>  まだありません。</Text>}
          {refsShown.map(resourceRow)}
          {refs.length > REFS_SHOWN && (
            <Button
              key="refs-toggle"
              plain
              dimColor
              label={isAllRefs ? '直近だけ表示' : `すべて表示 (+${refs.length - REFS_SHOWN})`}
              onPress={() => update($, showAllRefs, v => !v)}
            />
          )}
        </Box>

        {answered.length > 0 && (
          <Box flexDirection="column">
            {heading('gray', 'DONE')}
            {answered.map(q => (
              <Text dimColor key={q.id}>
                {'  '}
                {q.id}  {fit(q.text, width - 10)} → {q.answer ?? '取り下げ'}
              </Text>
            ))}
          </Box>
        )}
      </Box>
    )
  })
}
