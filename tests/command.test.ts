/**
 * Full-workflow tests for runHandoffCommand: guards, generation outcomes,
 * editor review, newSession wiring and audit ordering, via fake ctx/deps.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SessionHeader } from '@earendil-works/pi-coding-agent'
import { runHandoffCommand, type HandoffDeps, type HandoffGenerateInput } from '../handler.ts'
import {
  GOAL_START_PROMPT,
  type HandoffGenerationOutcome,
  SYSTEM_PROMPT,
  handoffResponseOutcome,
} from '../logic.ts'

interface Notify {
  message: string
  level: string
}

interface FixtureOptions {
  args?: string
  mode?: string
  model?: Record<string, unknown> | null
  messages?: unknown[]
  sessionFile?: string | undefined
  headers?: Record<string, SessionHeader | null>
  thinking?: unknown
  generate?: (input: HandoffGenerateInput) => Promise<HandoffGenerationOutcome>
  editorResult?: string | undefined
  newSessionMode?: 'ok' | 'cancelled' | 'throws'
  newSessionModes?: ('ok' | 'cancelled' | 'throws')[]
  estimateText?: (text: string) => number
  serializedText?: string
  auditThrows?: boolean
  noProjectionApi?: boolean
}

function makeFixture(options: FixtureOptions = {}) {
  const order: string[] = []
  const notifications: Notify[] = []
  const editorCalls: Array<{ title: string; body: string }> = []
  const generateCalls: HandoffGenerateInput[] = []
  const setupEntries: unknown[][] = []
  const auditCalls: Array<{ sessionFile: string; data: unknown }> = []
  const replacementNotifications: Notify[] = []
  const replacementEditorTexts: string[] = []
  const convertCalls: unknown[] = []
  const serializeCalls: unknown[] = []
  let newSessionOptions: Record<string, unknown> | undefined

  const model =
    options.model === null
      ? null
      : {
          contextWindow: 100000,
          maxTokens: 4096,
          reasoning: true,
          thinkingLevelMap: { low: 'low', medium: 'medium', high: 'high' } as Record<
            string,
            string | null
          >,
          ...options.model,
        }

  const messages = options.messages ?? [{ role: 'user', text: 'hello' }]
  const headers = options.headers ?? {
    '/s/current.jsonl': {
      type: 'session',
      id: 'cur',
      timestamp: '2025-01-01T00:00:00Z',
      cwd: '/repo',
      parentSession: '/s/parent.jsonl',
    } satisfies SessionHeader,
    '/s/parent.jsonl': {
      type: 'session',
      id: 'par',
      timestamp: '2025-01-01T00:00:00Z',
      cwd: '/repo',
    } satisfies SessionHeader,
  }
  const sessionFile = 'sessionFile' in options ? options.sessionFile : '/s/current.jsonl'
  const editorResult = 'editorResult' in options ? options.editorResult : 'EDITED PROMPT'
  const newSessionModes = [...(options.newSessionModes ?? [options.newSessionMode ?? 'ok'])]

  const ctx = {
    mode: options.mode ?? 'tui',
    model,
    ui: {
      notify: (message: string, level: string) => {
        notifications.push({ message, level })
      },
      editor: async (title: string, body: string) => {
        editorCalls.push({ title, body })
        return editorResult
      },
      setEditorText: () => {
        throw new Error('setEditorText called on the stale ctx')
      },
    },
    sessionManager: {
      buildSessionProjection: options.noProjectionApi ? undefined : () => ({ messages }),
      getSessionFile: () => sessionFile,
    },
    newSession: async (opts: Record<string, unknown>) => {
      newSessionOptions = opts
      const newSessionMode = newSessionModes.shift() ?? 'ok'
      if (newSessionMode === 'throws') throw new Error('switch exploded')
      if (newSessionMode === 'cancelled') return { cancelled: true }
      const setup = opts.setup as
        | ((sm: { appendCustomMessageEntry: (...args: unknown[]) => unknown }) => unknown)
        | undefined
      const withSession = opts.withSession as ((replaced: unknown) => unknown) | undefined
      order.push('setup')
      await setup?.({
        appendCustomMessageEntry: (...args: unknown[]) => {
          setupEntries.push(args)
        },
      })
      order.push('withSession')
      await withSession?.({
        ui: {
          notify: (message: string, level: string) => {
            replacementNotifications.push({ message, level })
          },
          setEditorText: (text: string) => {
            replacementEditorTexts.push(text)
          },
        },
        sessionManager: { getSessionFile: () => '/s/new.jsonl' },
      })
      return { cancelled: false }
    },
  }

  const generateImpl =
    options.generate ??
    (async () => ({ status: 'ok', text: 'GENERATED TEXT' }) as HandoffGenerationOutcome)

  const deps = {
    generate: async (input: HandoffGenerateInput) => {
      generateCalls.push(input)
      return generateImpl(input)
    },
    convertToLlm: (input: unknown) => {
      convertCalls.push(input)
      return 'LLM-MESSAGES'
    },
    serializeConversation: (converted: unknown) => {
      serializeCalls.push(converted)
      return options.serializedText ?? 'CONV-TEXT'
    },
    readHeader: async (file: string) => headers[file] ?? null,
    appendAuditEntry: (file: string, data: unknown) => {
      order.push('audit')
      if (options.auditThrows) throw new Error('audit disk full')
      auditCalls.push({ sessionFile: file, data })
    },
    estimateTextTokens: options.estimateText ?? ((text: string) => text.length),
  }

  const run = () =>
    runHandoffCommand(
      options.args ?? 'ship it',
      ctx as never,
      deps as unknown as HandoffDeps,
      options.thinking,
    )

  return {
    run,
    order,
    notifications,
    editorCalls,
    generateCalls: generateCalls as HandoffGenerateInput[],
    setupEntries,
    auditCalls,
    replacementNotifications,
    replacementEditorTexts,
    convertCalls,
    serializeCalls,
    get newSessionOptions() {
      return newSessionOptions
    },
  }
}

test('guard: non-tui mode notifies and never generates', async () => {
  const f = makeFixture({ mode: 'webview' })
  await f.run()
  assert.deepEqual(f.notifications, [
    { message: 'handoff requires interactive mode', level: 'error' },
  ])
  assert.equal(f.generateCalls.length, 0)
  assert.equal(f.newSessionOptions, undefined)
})

test('guard: missing model notifies and never generates', async () => {
  const f = makeFixture({ model: null })
  await f.run()
  assert.deepEqual(f.notifications, [{ message: 'No model selected', level: 'error' }])
  assert.equal(f.generateCalls.length, 0)
  assert.equal(f.newSessionOptions, undefined)
})

test('guard: missing buildSessionProjection notifies and never generates', async () => {
  const f = makeFixture({ noProjectionApi: true })
  await f.run()
  assert.equal(f.notifications.length, 1)
  assert.equal(f.notifications[0].level, 'error')
  assert.match(
    f.notifications[0].message,
    /missing required API: sessionManager\.buildSessionProjection/,
  )
  assert.equal(f.generateCalls.length, 0)
  assert.equal(f.newSessionOptions, undefined)
})

test('guard: empty projection messages notify and never generate', async () => {
  const f = makeFixture({ messages: [] })
  await f.run()
  assert.deepEqual(f.notifications, [{ message: 'No conversation to hand off', level: 'error' }])
  assert.equal(f.generateCalls.length, 0)
  assert.equal(f.newSessionOptions, undefined)
})

test('generation error notifies Handoff failed and skips all downstream', async () => {
  const f = makeFixture({
    generate: async () => ({ status: 'error', message: 'boom' }),
  })
  await f.run()
  assert.deepEqual(f.notifications, [{ message: 'Handoff failed: boom', level: 'error' }])
  assert.equal(f.editorCalls.length, 0)
  assert.equal(f.newSessionOptions, undefined)
  assert.equal(f.auditCalls.length, 0)
})

test('length stopReason via handoffResponseOutcome notifies Handoff failed', async () => {
  const f = makeFixture({
    generate: async () =>
      handoffResponseOutcome({ stopReason: 'length', content: [{ type: 'text', text: 'part' }] }),
  })
  await f.run()
  assert.equal(f.notifications.length, 1)
  assert.equal(f.notifications[0].level, 'error')
  assert.match(
    f.notifications[0].message,
    /^Handoff failed: Response was truncated \(stop reason: length\)/,
  )
  assert.equal(f.editorCalls.length, 0)
  assert.equal(f.newSessionOptions, undefined)
  assert.equal(f.auditCalls.length, 0)
})

test('generation cancelled notifies Cancelled and skips all downstream', async () => {
  const f = makeFixture({
    generate: async () => ({ status: 'cancelled' }),
  })
  await f.run()
  assert.deepEqual(f.notifications, [{ message: 'Cancelled', level: 'info' }])
  assert.equal(f.editorCalls.length, 0)
  assert.equal(f.newSessionOptions, undefined)
  assert.equal(f.auditCalls.length, 0)
})

test('editor cancel notifies Cancelled and skips newSession and audit', async () => {
  const f = makeFixture({ editorResult: undefined })
  await f.run()
  assert.deepEqual(f.notifications, [{ message: 'Cancelled', level: 'info' }])
  assert.equal(f.newSessionOptions, undefined)
  assert.equal(f.auditCalls.length, 0)
})

test('goal success wires generate, editor chain, setup, withSession and late audit', async () => {
  const f = makeFixture({ args: '  ship it  ' })
  await f.run()

  assert.equal(f.generateCalls.length, 1)
  const input = f.generateCalls[0]
  assert.equal(input.systemPrompt, SYSTEM_PROMPT)
  assert.equal(
    input.userContent,
    "## Conversation History\n\nCONV-TEXT\n\n## User's Goal for New Thread\n\nship it",
  )
  assert.equal('reasoning' in input, false)

  assert.deepEqual(f.convertCalls, [[{ role: 'user', text: 'hello' }]])
  assert.deepEqual(f.serializeCalls, ['LLM-MESSAGES'])

  assert.equal(f.editorCalls.length, 1)
  assert.equal(f.editorCalls[0].title, 'Edit handoff prompt')
  const body = f.editorCalls[0].body
  assert.ok(body.startsWith('GENERATED TEXT'))
  assert.ok(body.includes('## Session History'))
  assert.ok(body.includes('1. /s/current.jsonl'))
  assert.ok(body.includes('2. /s/parent.jsonl'))

  assert.equal(f.newSessionOptions?.parentSession, '/s/current.jsonl')
  assert.deepEqual(f.setupEntries, [['handoff', 'EDITED PROMPT', true, { goal: 'ship it' }]])
  assert.deepEqual(f.replacementEditorTexts, [GOAL_START_PROMPT])
  assert.deepEqual(f.replacementNotifications, [
    { message: 'Press Enter to start the goal.', level: 'info' },
  ])
  assert.deepEqual(f.notifications, [])

  assert.deepEqual(f.auditCalls, [
    {
      sessionFile: '/s/current.jsonl',
      data: { goal: 'ship it', prompt: 'EDITED PROMPT', newSessionFile: '/s/new.jsonl' },
    },
  ])
  assert.deepEqual(f.order, ['setup', 'withSession', 'audit'])
})

test('no-goal success omits goal section, uses empty setup details, and still audits', async () => {
  const f = makeFixture({ args: '   ' })
  await f.run()
  assert.equal(f.generateCalls[0].userContent, '## Conversation History\n\nCONV-TEXT')
  assert.deepEqual(f.setupEntries, [['handoff', 'EDITED PROMPT', true, {}]])
  assert.deepEqual(f.replacementEditorTexts, [])
  assert.deepEqual(f.replacementNotifications, [
    { message: 'Handoff ready. Type your next instruction.', level: 'info' },
  ])
  assert.deepEqual(f.auditCalls, [
    {
      sessionFile: '/s/current.jsonl',
      data: { goal: undefined, prompt: 'EDITED PROMPT', newSessionFile: '/s/new.jsonl' },
    },
  ])
  assert.deepEqual(f.order, ['setup', 'withSession', 'audit'])
})

test('newSession cancelled notifies and runs no setup or audit', async () => {
  const f = makeFixture({ newSessionMode: 'cancelled' })
  await f.run()
  assert.deepEqual(f.notifications, [{ message: 'New session cancelled', level: 'info' }])
  assert.deepEqual(f.order, [])
  assert.equal(f.setupEntries.length, 0)
  assert.equal(f.auditCalls.length, 0)
})

test('cancelled newSession writes no audit; retry records exactly one audit entry', async () => {
  const f = makeFixture({ newSessionModes: ['cancelled', 'ok'] })
  await f.run()
  assert.equal(f.auditCalls.length, 0)
  await f.run()
  assert.equal(f.auditCalls.length, 1)
  assert.deepEqual(f.auditCalls[0].sessionFile, '/s/current.jsonl')
  assert.deepEqual(f.order, ['setup', 'withSession', 'audit'])
  assert.deepEqual(f.notifications, [{ message: 'New session cancelled', level: 'info' }])
})

test('newSession throw rejects the command and writes no audit', async () => {
  const f = makeFixture({ newSessionMode: 'throws' })
  await assert.rejects(f.run(), /switch exploded/)
  assert.equal(f.auditCalls.length, 0)
  assert.deepEqual(f.order, [])
})

test('audit throw warns on the replacement ctx but keeps the switch', async () => {
  const f = makeFixture({ auditThrows: true })
  await f.run()
  assert.deepEqual(f.replacementEditorTexts, [GOAL_START_PROMPT])
  const warn = f.replacementNotifications.find((n) => n.level === 'warning')
  assert.ok(warn)
  assert.match(warn.message, /^Handoff audit failed: /)
  assert.ok(warn.message.includes('audit disk full'))
  assert.deepEqual(f.notifications, [])
  assert.deepEqual(f.order, ['setup', 'withSession', 'audit'])
})

test('undefined current session file completes without any audit', async () => {
  const f = makeFixture({ sessionFile: undefined })
  await f.run()
  assert.equal(f.auditCalls.length, 0)
  assert.deepEqual(f.order, ['setup', 'withSession'])
  assert.equal(f.editorCalls[0].body, 'GENERATED TEXT')
})

test('thinking flag low sends reasoning low to generate', async () => {
  const f = makeFixture({ thinking: 'low' })
  await f.run()
  assert.equal(f.generateCalls[0].reasoning, 'low')
})

test('default and off thinking send no reasoning key', async () => {
  for (const thinking of [undefined, 'off']) {
    const f = makeFixture({ thinking })
    await f.run()
    assert.equal('reasoning' in f.generateCalls[0], false)
  }
})

test('invalid thinking flag errors before generate', async () => {
  const f = makeFixture({ thinking: 'turbo' })
  await f.run()
  assert.equal(f.notifications.length, 1)
  assert.equal(f.notifications[0].level, 'error')
  assert.match(f.notifications[0].message, /Invalid handoff-thinking value "turbo"/)
  assert.equal(f.generateCalls.length, 0)
})

test('reasoning-disabled model rejects a thinking flag before generate', async () => {
  const f = makeFixture({ thinking: 'high', model: { reasoning: false } })
  await f.run()
  assert.equal(f.notifications.length, 1)
  assert.match(f.notifications[0].message, /does not support thinking/)
  assert.equal(f.generateCalls.length, 0)
})

test('null thinkingLevelMap entry rejects the level before generate', async () => {
  const f = makeFixture({
    thinking: 'medium',
    model: { thinkingLevelMap: { medium: null } },
  })
  await f.run()
  assert.equal(f.notifications.length, 1)
  assert.match(f.notifications[0].message, /does not support thinking level 'medium'/)
  assert.equal(f.generateCalls.length, 0)
})

test('long transcript truncates with warning and matching omission marker', async () => {
  const f = makeFixture({
    serializedText: 'x'.repeat(5000),
    model: { contextWindow: 2000, maxTokens: 100 },
  })
  await f.run()
  assert.equal(f.notifications.length, 1)
  const warn = f.notifications[0]
  assert.equal(warn.level, 'warning')
  const omitted = Number(/omitted (\d+) earlier/.exec(warn.message)?.[1])
  assert.ok(omitted > 0)
  assert.match(warn.message, /^Handoff input truncated: omitted \d+ earlier characters\.$/)

  const userContent = f.generateCalls[0].userContent
  assert.ok(userContent.includes("## User's Goal for New Thread\n\nship it"))
  assert.ok(userContent.includes('x'.repeat(100)))
  const marker =
    /\[\.\.\. earlier conversation omitted to fit the model context window: (\d+) characters \.\.\.\]/.exec(
      userContent,
    )
  assert.ok(marker)
  assert.equal(Number(marker[1]), omitted)
})

test('tiny context window fails before generate', async () => {
  const f = makeFixture({
    serializedText: 'x'.repeat(3000),
    model: { contextWindow: 100, maxTokens: 50 },
  })
  await f.run()
  assert.equal(f.notifications.length, 1)
  assert.equal(f.notifications[0].level, 'error')
  assert.match(f.notifications[0].message, /^Handoff failed: Context window too small/)
  assert.equal(f.generateCalls.length, 0)
  assert.equal(f.newSessionOptions, undefined)
})

test('projection messages flow through convertToLlm and serializeConversation', async () => {
  const messages = [
    { role: 'user', text: 'a' },
    { role: 'assistant', text: 'b' },
  ]
  const f = makeFixture({ messages, serializedText: 'SERIALIZED' })
  await f.run()
  assert.deepEqual(f.convertCalls, [messages])
  assert.deepEqual(f.serializeCalls, ['LLM-MESSAGES'])
  assert.ok(f.generateCalls[0].userContent.includes('SERIALIZED'))
})
