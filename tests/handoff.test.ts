import assert from 'node:assert/strict'
import { promises as fsp } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { SessionHeader } from '@earendil-works/pi-coding-agent'
import {
  DEFAULT_HANDOFF_THINKING,
  GOAL_START_PROMPT,
  HANDOFF_THINKING_LEVELS,
  MIN_PI_VERSION,
  MIN_RETAINED_CONVERSATION_CHARS,
  SYSTEM_PROMPT,
  SYSTEM_PROMPT_CONTEXT,
  buildHandoffSession,
  collectSessionChain,
  handoffGeneration,
  handoffResponseOutcome,
  piCompatibilityError,
  prepareHandoffGeneration,
  readSessionHeader,
  resolveHandoffReasoning,
  resolveHandoffThinking,
  sessionHistorySection,
  sessionProjectionCompatibilityError,
} from '../logic.ts'

async function withTempFile(
  name: string,
  content: string | undefined,
  fn: (file: string) => Promise<void>,
): Promise<void> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'handoff-test-'))
  const file = path.join(dir, name)
  try {
    if (content !== undefined) await fsp.writeFile(file, content)
    await fn(file)
  } finally {
    await fsp.rm(dir, { recursive: true, force: true })
  }
}

const sampleHeader = {
  type: 'session',
  id: 'h1',
  timestamp: '2025-01-01T00:00:00Z',
  cwd: '/repo',
  parentSession: '/s/parent.jsonl',
} satisfies SessionHeader

test('readSessionHeader parses the header line and ignores later entries', async () => {
  await withTempFile(
    's.jsonl',
    `${JSON.stringify(sampleHeader)}\n{"type":"message"}\n`,
    async (file) => {
      assert.deepEqual(await readSessionHeader(file), sampleHeader)
    },
  )
})

test('readSessionHeader parses a first line longer than one read chunk', async () => {
  const longHeader = { ...sampleHeader, padding: 'x'.repeat(100 * 1024) }
  await withTempFile(
    's.jsonl',
    `${JSON.stringify(longHeader)}\n{"type":"message"}\n`,
    async (file) => {
      const parsed = await readSessionHeader(file)
      assert.ok(parsed)
      assert.equal(parsed.id, 'h1')
      assert.equal((parsed as { padding?: string }).padding?.length, 100 * 1024)
    },
  )
})

test('readSessionHeader parses a header-only file without a trailing newline', async () => {
  await withTempFile('s.jsonl', JSON.stringify(sampleHeader), async (file) => {
    assert.deepEqual(await readSessionHeader(file), sampleHeader)
  })
})

test('readSessionHeader returns null for a missing file', async () => {
  await withTempFile('s.jsonl', undefined, async (file) => {
    assert.equal(await readSessionHeader(file), null)
  })
})

test('readSessionHeader returns null for malformed JSON', async () => {
  await withTempFile('s.jsonl', 'not json at all\n{"type":"message"}\n', async (file) => {
    assert.equal(await readSessionHeader(file), null)
  })
})

test('readSessionHeader returns null for an empty file', async () => {
  await withTempFile('s.jsonl', '', async (file) => {
    assert.equal(await readSessionHeader(file), null)
  })
})

test('session chain walks ancestors, newest first, and survives cycles', async () => {
  const headers: Record<string, SessionHeader | undefined> = {
    '/s/3.jsonl': {
      type: 'session',
      id: '3',
      timestamp: '',
      cwd: '/',
      parentSession: '/s/2.jsonl',
    },
    '/s/2.jsonl': {
      type: 'session',
      id: '2',
      timestamp: '',
      cwd: '/',
      parentSession: '/s/1.jsonl',
    },
    '/s/1.jsonl': {
      type: 'session',
      id: '1',
      timestamp: '',
      cwd: '/',
      parentSession: '/s/3.jsonl',
    },
  }
  const readHeader = async (file: string) => headers[file] ?? null
  assert.deepEqual(await collectSessionChain('/s/3.jsonl', readHeader), [
    '/s/3.jsonl',
    '/s/2.jsonl',
    '/s/1.jsonl',
  ])
  assert.deepEqual(await collectSessionChain(undefined, readHeader), [])
})

test('history section is empty without a chain and lists paths otherwise', () => {
  assert.equal(sessionHistorySection([]), '')
  const section = sessionHistorySection(['/s/2.jsonl', '/s/1.jsonl'])
  assert.match(section, /1\. \/s\/2\.jsonl/)
  assert.match(section, /pi --session <path>/)
})

test('setup appends the handoff prompt with goal metadata', async () => {
  const built = buildHandoffSession({
    parentSession: '/s/current.jsonl',
    goal: 'ship it',
    prompt: 'draft',
  })
  assert.ok(built.setup)
  const calls: unknown[][] = []
  const fakeSessionManager = {
    appendCustomMessageEntry: (...args: unknown[]) => {
      calls.push(args)
      return 'entry-id'
    },
  }
  await built.setup(fakeSessionManager as never)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0], ['handoff', 'draft', true, { goal: 'ship it' }])
})

test('withSession with goal sets GOAL_START_PROMPT, notifies to press Enter, and passes audit data', async () => {
  const switched: unknown[][] = []
  const built = buildHandoffSession({
    parentSession: '/s/current.jsonl',
    goal: 'ship it',
    prompt: 'draft',
    onSwitched: (...args: unknown[]) => {
      switched.push(args)
    },
  })
  assert.ok(built.withSession)
  const notifyCalls: unknown[][] = []
  const editorCalls: string[] = []
  const fakeCtx = {
    ui: {
      notify: (...args: unknown[]) => {
        notifyCalls.push(args)
      },
      setEditorText: (text: string) => {
        editorCalls.push(text)
      },
    },
    sessionManager: { getSessionFile: () => '/s/new.jsonl' },
  }
  await built.withSession(fakeCtx as never)
  assert.deepEqual(editorCalls, [GOAL_START_PROMPT])
  assert.deepEqual(notifyCalls, [['Press Enter to start the goal.', 'info']])
  assert.equal(switched.length, 1)
  assert.equal(switched[0][0], fakeCtx)
  assert.deepEqual(switched[0][1], {
    goal: 'ship it',
    prompt: 'draft',
    newSessionFile: '/s/new.jsonl',
  })
})

test('withSession without goal leaves editor untouched and notifies ready', async () => {
  for (const goal of [undefined, '   ']) {
    const switched: unknown[][] = []
    const built = buildHandoffSession({
      parentSession: '/s/current.jsonl',
      goal,
      prompt: 'draft',
      onSwitched: (...args: unknown[]) => {
        switched.push(args)
      },
    })
    assert.ok(built.withSession)
    const notifyCalls: unknown[][] = []
    const editorCalls: string[] = []
    const fakeCtx = {
      ui: {
        notify: (...args: unknown[]) => {
          notifyCalls.push(args)
        },
        setEditorText: (text: string) => {
          editorCalls.push(text)
        },
      },
      sessionManager: { getSessionFile: () => '/s/new.jsonl' },
    }
    await built.withSession(fakeCtx as never)
    assert.deepEqual(editorCalls, [])
    assert.deepEqual(notifyCalls, [['Handoff ready. Type your next instruction.', 'info']])
    assert.equal(switched.length, 1)
    assert.deepEqual(switched[0][1], {
      goal,
      prompt: 'draft',
      newSessionFile: '/s/new.jsonl',
    })
  }
})

test('audit callback runs only inside withSession, after the switch', async () => {
  let auditCalls = 0
  const built = buildHandoffSession({
    parentSession: '/s/current.jsonl',
    goal: 'ship it',
    prompt: 'draft',
    onSwitched: () => {
      auditCalls += 1
    },
  })
  assert.equal(auditCalls, 0)
  assert.ok(built.setup)
  await built.setup({
    appendCustomMessageEntry: () => 'entry-id',
  } as never)
  assert.equal(auditCalls, 0)
  assert.ok(built.withSession)
  await built.withSession({
    ui: { notify: () => {}, setEditorText: () => {} },
    sessionManager: { getSessionFile: () => '/s/new.jsonl' },
  } as never)
  assert.equal(auditCalls, 1)
})

test('withSession works without an onSwitched callback', async () => {
  const built = buildHandoffSession({ parentSession: '/s/c.jsonl', prompt: 'draft' })
  assert.ok(built.withSession)
  const notifyCalls: unknown[][] = []
  await built.withSession({
    ui: {
      notify: (...args: unknown[]) => {
        notifyCalls.push(args)
      },
    },
    sessionManager: { getSessionFile: () => '/s/new.jsonl' },
  } as never)
  assert.deepEqual(notifyCalls, [['Handoff ready. Type your next instruction.', 'info']])
})

test('parentSession passes through unchanged', () => {
  assert.equal(
    buildHandoffSession({ parentSession: '/s/current.jsonl', goal: 'g', prompt: 'p' })
      .parentSession,
    '/s/current.jsonl',
  )
  assert.equal(
    buildHandoffSession({ parentSession: undefined, goal: 'g', prompt: 'p' }).parentSession,
    undefined,
  )
})

test('handoffGeneration with a goal uses SYSTEM_PROMPT and the exact template', () => {
  const { systemPrompt, userContent } = handoffGeneration({
    goal: 'Ship it',
    conversationText: 'CONV',
  })
  assert.equal(systemPrompt, SYSTEM_PROMPT)
  assert.equal(
    userContent,
    "## Conversation History\n\nCONV\n\n## User's Goal for New Thread\n\nShip it",
  )
})

test('handoffGeneration without a goal uses SYSTEM_PROMPT_CONTEXT and history only', () => {
  for (const goal of [undefined, '   ']) {
    const { systemPrompt, userContent } = handoffGeneration({ goal, conversationText: 'CONV' })
    assert.equal(systemPrompt, SYSTEM_PROMPT_CONTEXT)
    assert.equal(userContent, '## Conversation History\n\nCONV')
    assert.ok(!userContent.includes("## User's Goal"))
    assert.ok(!systemPrompt.includes('## Task'))
  }
})

test('SYSTEM_PROMPT_CONTEXT has no Task block or user goal reference', () => {
  assert.ok(!SYSTEM_PROMPT_CONTEXT.includes('## Task'))
  assert.ok(!SYSTEM_PROMPT_CONTEXT.includes("user's goal"))
})

test('buildHandoffSession without goal appends empty details, with goal passes it through', async () => {
  for (const [goal, expected] of [
    [undefined, {}],
    ['ship it', { goal: 'ship it' }],
  ] as const) {
    const built = buildHandoffSession({ parentSession: '/s/c.jsonl', goal, prompt: 'draft' })
    assert.ok(built.setup)
    const calls: unknown[][] = []
    await built.setup({
      appendCustomMessageEntry: (...args: unknown[]) => {
        calls.push(args)
        return 'entry-id'
      },
    } as never)
    assert.deepEqual(calls[0], ['handoff', 'draft', true, expected])
  }
})

test('handoffResponseOutcome maps aborted to cancelled', () => {
  assert.deepEqual(handoffResponseOutcome({ stopReason: 'aborted', content: [] }), {
    status: 'cancelled',
  })
})

test('handoffResponseOutcome maps error to errorMessage, falling back to Unknown error', () => {
  assert.deepEqual(
    handoffResponseOutcome({ stopReason: 'error', errorMessage: 'boom', content: [] }),
    { status: 'error', message: 'boom' },
  )
  assert.deepEqual(handoffResponseOutcome({ stopReason: 'error', content: [] }), {
    status: 'error',
    message: 'Unknown error',
  })
})

test('handoffResponseOutcome maps length to a truncated error with retry guidance', () => {
  const outcome = handoffResponseOutcome({
    stopReason: 'length',
    content: [{ type: 'text', text: 'partial' }],
  })
  assert.equal(outcome.status, 'error')
  if (outcome.status !== 'error') return
  assert.match(outcome.message, /truncat/i)
  assert.match(outcome.message, /stop reason/i)
  assert.match(outcome.message, /length/i)
  assert.match(outcome.message, /retry/i)
  assert.match(outcome.message, /larger output limit/i)
})

test('handoffResponseOutcome joins only text blocks with newlines', () => {
  const outcome = handoffResponseOutcome({
    stopReason: 'stop',
    content: [
      { type: 'thinking', text: 'internal' },
      { type: 'text', text: 'first' },
      { type: 'toolCall' },
      { type: 'text', text: 'second' },
    ],
  })
  assert.deepEqual(outcome, { status: 'ok', text: 'first\nsecond' })
})

test('handoffResponseOutcome errors on thinking-only and empty text, naming stop reason and types', () => {
  const thinkingOnly = handoffResponseOutcome({
    stopReason: 'stop',
    content: [{ type: 'thinking' }],
  })
  assert.deepEqual(thinkingOnly, {
    status: 'error',
    message: 'No text in response. Stop reason: stop, content types: thinking',
  })
  const emptyText = handoffResponseOutcome({
    stopReason: 'toolUse',
    content: [{ type: 'text', text: '' }],
  })
  assert.deepEqual(emptyText, {
    status: 'error',
    message: 'No text in response. Stop reason: toolUse, content types: text',
  })
})

const charTokens = (text: string): number => text.length

function assertNoLoneSurrogates(text: string): void {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1)
      assert.ok(next >= 0xdc00 && next <= 0xdfff, `lone high surrogate at index ${i}`)
      i += 1
    } else {
      assert.ok(code < 0xdc00 || code > 0xdfff, `lone low surrogate at index ${i}`)
    }
  }
}

test('prepareHandoffGeneration returns the prompt unchanged when it fits', () => {
  const result = prepareHandoffGeneration({
    goal: 'Ship it',
    conversationText: 'CONV',
    contextWindow: 100_000,
    maxOutputTokens: 4096,
    estimateText: charTokens,
  })
  assert.deepEqual(result, {
    ...handoffGeneration({ goal: 'Ship it', conversationText: 'CONV' }),
    truncated: false,
    omittedChars: 0,
  })
})

test('prepareHandoffGeneration truncates with a marker, keeping recent tail and goal text', () => {
  const result = prepareHandoffGeneration({
    goal: 'Ship it',
    conversationText: 'H'.repeat(1000) + 'M'.repeat(3000) + 'RECENT-TAIL',
    contextWindow: 4000,
    maxOutputTokens: 1000,
    estimateText: charTokens,
  })
  assert.ok(!('error' in result), JSON.stringify(result))
  assert.equal(result.truncated, true)
  assert.match(
    result.userContent,
    /earlier conversation omitted to fit the model context window: \d+ characters/,
  )
  assert.ok(result.userContent.includes('RECENT-TAIL'), 'recent tail preserved')
  assert.ok(result.userContent.includes('Ship it'), 'goal text preserved')
  assert.ok(result.userContent.includes('MMMM'), 'near-tail conversation preserved')
  assert.ok(!result.userContent.includes('HHHH'), 'early conversation omitted')
  assert.ok(charTokens(result.systemPrompt) + charTokens(result.userContent) <= 4000 - 1000)
})

test('omitted count matches the retained tail exactly', () => {
  const conversationText = 'x'.repeat(10_000)
  const result = prepareHandoffGeneration({
    goal: undefined,
    conversationText,
    contextWindow: 4000,
    maxOutputTokens: 1000,
    estimateText: charTokens,
  })
  assert.ok(!('error' in result), JSON.stringify(result))
  const match = result.userContent.match(
    /earlier conversation omitted to fit the model context window: (\d+) characters/,
  )
  assert.ok(match)
  const markerCount = Number(match[1])
  const afterMarker = result.userContent.split(' characters ...]\n\n')[1]
  assert.equal(markerCount, conversationText.length - afterMarker.length)
  assert.equal(result.omittedChars, markerCount)
  assert.ok(conversationText.endsWith(afterMarker))
  assert.ok(afterMarker.length >= MIN_RETAINED_CONVERSATION_CHARS)
})

test('truncation never splits a surrogate pair', () => {
  const conversationText = 'a'.repeat(2000) + '\u{1f600}' + 'b'.repeat(2000)
  for (let contextWindow = 2500; contextWindow <= 6600; contextWindow += 1) {
    const result = prepareHandoffGeneration({
      goal: undefined,
      conversationText,
      contextWindow,
      maxOutputTokens: 1000,
      estimateText: charTokens,
    })
    if ('error' in result) continue
    assertNoLoneSurrogates(result.userContent)
  }
})

test('prepareHandoffGeneration errors on a too-small context window', () => {
  const negativeBudget = prepareHandoffGeneration({
    goal: undefined,
    conversationText: 'short',
    contextWindow: 500,
    maxOutputTokens: 4096,
    estimateText: charTokens,
  })
  assert.ok('error' in negativeBudget)
  assert.match(negativeBudget.error, /context window/i)
  assert.match(negativeBudget.error, /500/)
  assert.match(negativeBudget.error, /shorten/i)
  assert.match(negativeBudget.error, /larger context/i)

  const noRoomForMinimum = prepareHandoffGeneration({
    goal: undefined,
    conversationText: 'c'.repeat(3000),
    contextWindow:
      1000 + charTokens(SYSTEM_PROMPT_CONTEXT) + '## Conversation History\n\n'.length + 200,
    maxOutputTokens: 1000,
    estimateText: charTokens,
  })
  assert.ok('error' in noRoomForMinimum)
  assert.match(noRoomForMinimum.error, /256/)
  assert.match(noRoomForMinimum.error, /context window/i)
})

test('maxOutputTokens shrinks the input budget and caps at 8192', () => {
  const conversationText = 'y'.repeat(8000)
  const omittedWith = (maxOutputTokens: number | undefined): number => {
    const result = prepareHandoffGeneration({
      goal: undefined,
      conversationText,
      contextWindow: 9500,
      maxOutputTokens,
      estimateText: charTokens,
    })
    assert.ok(!('error' in result), JSON.stringify(result))
    return result.omittedChars
  }
  const o1000 = omittedWith(1000)
  const o4000 = omittedWith(4000)
  assert.ok(o1000 > 0)
  assert.ok(o4000 > o1000)
  assert.equal(omittedWith(undefined), omittedWith(4096))
  assert.equal(omittedWith(100_000), omittedWith(50_000))
})

test('resolveHandoffThinking defaults to off and parses every level', () => {
  assert.deepEqual(resolveHandoffThinking(undefined), { level: 'off' })
  assert.equal(DEFAULT_HANDOFF_THINKING, 'off')
  for (const level of HANDOFF_THINKING_LEVELS) {
    assert.deepEqual(resolveHandoffThinking(level), { level })
  }
})

test('resolveHandoffThinking rejects invalid values, naming the allowed levels', () => {
  for (const bad of ['ultra', '', 42, null, true, {}]) {
    const result = resolveHandoffThinking(bad)
    assert.ok('error' in result, JSON.stringify(bad))
    for (const level of HANDOFF_THINKING_LEVELS) {
      assert.ok(result.error.includes(level), `error must name '${level}'`)
    }
  }
})

test('resolveHandoffReasoning omits reasoning for off', () => {
  assert.deepEqual(resolveHandoffReasoning('off', {}), {})
  assert.deepEqual(resolveHandoffReasoning('off', { reasoning: false }), {})
  assert.ok(!('reasoning' in resolveHandoffReasoning('off', {})))
})

test('resolveHandoffReasoning maps a supported level, allowing a missing map entry', () => {
  assert.deepEqual(resolveHandoffReasoning('high', {}), { reasoning: 'high' })
  assert.deepEqual(resolveHandoffReasoning('max', { reasoning: true }), { reasoning: 'max' })
  assert.deepEqual(resolveHandoffReasoning('low', { thinkingLevelMap: { low: 'think-3' } }), {
    reasoning: 'low',
  })
})

test('resolveHandoffReasoning errors on a null map entry and on reasoning false', () => {
  const nullEntry = resolveHandoffReasoning('xhigh', {
    thinkingLevelMap: { xhigh: null },
  })
  assert.ok('error' in nullEntry)
  assert.match(nullEntry.error, /xhigh/)

  const noReasoning = resolveHandoffReasoning('minimal', { reasoning: false })
  assert.ok('error' in noReasoning)
  assert.match(noReasoning.error, /minimal/)
  assert.match(noReasoning.error, /'off'/)
})

const fullCapabilities = {
  BorderedLoader: class {},
  convertToLlm: () => [],
  serializeConversation: () => '',
  estimateTokens: () => 0,
  SessionManager: class {},
}

test('piCompatibilityError rejects a pi version below the minimum, naming the found version', () => {
  const error = piCompatibilityError('1.9.9', fullCapabilities)
  assert.ok(error)
  assert.match(error, /1\.9\.9/)
  assert.match(error, new RegExp(MIN_PI_VERSION.replace(/\./g, '\\.')))
  assert.match(error, /pi >=/)
})

test('piCompatibilityError accepts 1.10 and newer versions', () => {
  assert.equal(piCompatibilityError('1.10.0', fullCapabilities), undefined)
  assert.equal(piCompatibilityError('1.11.2', fullCapabilities), undefined)
  assert.equal(piCompatibilityError('2.0.0', fullCapabilities), undefined)
})

test('piCompatibilityError passes with capabilities and no version', () => {
  assert.equal(piCompatibilityError(undefined, fullCapabilities), undefined)
})

test('piCompatibilityError names missing required APIs and the pi minimum', () => {
  const error = piCompatibilityError('1.10.0', {
    ...fullCapabilities,
    estimateTokens: undefined,
    SessionManager: undefined,
  })
  assert.ok(error)
  assert.match(error, /estimateTokens/)
  assert.match(error, /SessionManager/)
  assert.match(error, new RegExp(MIN_PI_VERSION.replace(/\./g, '\\.')))
  assert.match(error, /missing required API/)
})

test('sessionProjectionCompatibilityError checks for buildSessionProjection', () => {
  assert.equal(
    sessionProjectionCompatibilityError({ buildSessionProjection: () => ({ messages: [] }) }),
    undefined,
  )
  for (const bad of [{}, undefined, null, { buildSessionProjection: 5 }]) {
    const error = sessionProjectionCompatibilityError(bad)
    assert.ok(error, JSON.stringify(bad))
    assert.match(error, /buildSessionProjection/)
    assert.match(error, new RegExp(MIN_PI_VERSION.replace(/\./g, '\\.')))
  }
})
