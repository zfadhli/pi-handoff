import assert from 'node:assert/strict'
import { promises as fsp } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { SessionHeader } from '@earendil-works/pi-coding-agent'
import {
  SYSTEM_PROMPT,
  SYSTEM_PROMPT_CONTEXT,
  buildHandoffSession,
  collectSessionChain,
  handoffGeneration,
  readSessionHeader,
  sessionHistorySection,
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

test('withSession notifies once and touches nothing else', async () => {
  const built = buildHandoffSession({
    parentSession: '/s/current.jsonl',
    goal: 'ship it',
    prompt: 'draft',
  })
  assert.ok(built.withSession)
  const notifyCalls: unknown[][] = []
  const touched: string[] = []
  const fakeUi = new Proxy(
    {
      notify: (...args: unknown[]) => {
        notifyCalls.push(args)
      },
    },
    {
      get(target, prop, receiver) {
        touched.push(`ui.${String(prop)}`)
        return Reflect.get(target, prop, receiver)
      },
    },
  )
  const fakeCtx = new Proxy(
    { ui: fakeUi },
    {
      get(target, prop, receiver) {
        touched.push(String(prop))
        return Reflect.get(target, prop, receiver)
      },
    },
  )
  await built.withSession(fakeCtx as never)
  assert.equal(notifyCalls.length, 1)
  assert.deepEqual(notifyCalls[0], ['Handoff ready. Type your next instruction.', 'info'])
  assert.deepEqual(touched, ['ui', 'ui.notify'])
  assert.ok(!touched.some((t) => t.includes('setEditorText')))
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
