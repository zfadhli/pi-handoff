import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SYSTEM_PROMPT, SYSTEM_PROMPT_CONTEXT } from '../../logic.ts'
import type { SessionContextMessage } from '../session-context.ts'
import { buildGenerationInput, finalizePrompt, serializeMessages } from '../prompt.ts'

test('serializeMessages renders the mixed transcript like pi serializeConversation', () => {
  // pi 1.10 omits thinking and emits separate [Assistant] /
  // [Assistant tool calls] parts; tool args render as name(k=JSON). Multi-text
  // user/toolResult content arrives already joined with "" by session-context
  // (pi contentText sep).
  const messages: SessionContextMessage[] = [
    { role: 'user', text: 'Add retries to the fetch call' },
    { role: 'assistant', text: 'Read the file first.' },
    { role: 'assistantToolCalls', text: 'read(path="src/fetch.ts")' },
    { role: 'toolResult', text: 'const x = fetch(url)' },
    { role: 'user', text: 'Ran `ls`\n```\nout\n```' },
    {
      role: 'compactionSummary',
      text: 'The conversation history before this point was compacted into the following summary:\n\n<summary>\nOld work.\n</summary>',
    },
  ]
  assert.equal(
    serializeMessages(messages),
    '[User]: Add retries to the fetch call\n\n' +
      '[Assistant]: Read the file first.\n\n' +
      '[Assistant tool calls]: read(path="src/fetch.ts")\n\n' +
      '[Tool result]: const x = fetch(url)\n\n' +
      '[User]: Ran `ls`\n```\nout\n```\n\n' +
      '[User]: The conversation history before this point was compacted into the following summary:\n\n<summary>\nOld work.\n</summary>',
  )
})

test('tool results truncate without splitting a surrogate pair', () => {
  // 😀 is a surrogate pair; the 2000 cut lands inside it, so pi's sliceHead
  // drops the trailing high surrogate: 1999 a's survive and the marker still
  // counts full length minus 2000.
  const text = 'a'.repeat(1999) + '\u{1F600}' + 'tail'
  const out = serializeMessages([{ role: 'toolResult', text }])
  assert.equal(
    out,
    `[Tool result]: ${'a'.repeat(1999)}\n\n[... ${text.length - 2000} more characters truncated]`,
  )
  assert.ok(!/[\uD800-\uDFFF]/.test(out), 'no lone surrogate in output')
})

test('buildGenerationInput matches the extension inline template', () => {
  const { systemPrompt, userContent } = buildGenerationInput('Ship it', 'CONV')
  assert.equal(systemPrompt, SYSTEM_PROMPT)
  assert.equal(
    userContent,
    "## Conversation History\n\nCONV\n\n## User's Goal for New Thread\n\nShip it",
  )
})

test('buildGenerationInput without a goal uses the context-only template', () => {
  const { systemPrompt, userContent } = buildGenerationInput(undefined, 'CONV')
  assert.equal(systemPrompt, SYSTEM_PROMPT_CONTEXT)
  assert.equal(userContent, '## Conversation History\n\nCONV')
  assert.ok(!userContent.includes("## User's Goal"))
})

test('finalizePrompt concatenates generated text and session section', () => {
  assert.equal(
    finalizePrompt('PROMPT', '\n\n## Session History\n...'),
    'PROMPT\n\n## Session History\n...',
  )
})
