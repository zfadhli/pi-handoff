import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import {
  buildSessionContext,
  leafIdFromJsonl,
  readSessionContext,
  readSessionLeafId,
} from '../session-context.ts'

const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')

const fixturePath = (name: string): string =>
  fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url))

test('no compaction keeps user, assistant, and toolResult in order', async () => {
  const jsonl = fixture('basic.jsonl')
  assert.deepEqual(buildSessionContext(jsonl), [
    { role: 'user', text: 'Hello' },
    { role: 'assistant', text: 'Hi there' },
    { role: 'toolResult', text: 'result ok' },
  ])
  assert.deepEqual(await readSessionContext(fixturePath('basic.jsonl')), buildSessionContext(jsonl))
})

test('compaction replaces prior messages with the summary plus kept range', () => {
  assert.deepEqual(buildSessionContext(fixture('compaction.jsonl')), [
    {
      role: 'compactionSummary',
      text: 'The conversation history before this point was compacted into the following summary:\n\n<summary>\nearly chat recap\n</summary>',
    },
    { role: 'user', text: 'later question' },
    { role: 'assistant', text: 'later answer' },
  ])
})

test('retain-none compaction keeps only the summary and post-compaction entries', () => {
  assert.deepEqual(buildSessionContext(fixture('retain-none.jsonl')), [
    {
      role: 'compactionSummary',
      text: 'The conversation history before this point was compacted into the following summary:\n\n<summary>\nfull reset\n</summary>',
    },
    { role: 'user', text: 'fresh start' },
    { role: 'assistant', text: 'fresh answer' },
  ])
})

test('pi-written compaction fixture: summary first, kept range, post-compaction after', () => {
  const jsonl = fixture('real-compaction.jsonl')
  const messages = buildSessionContext(jsonl)
  assert.deepEqual(messages, [
    {
      role: 'compactionSummary',
      text: 'The conversation history before this point was compacted into the following summary:\n\n<summary>\nUser asked for two exact-phrase replies; assistant gave both.\n</summary>',
    },
    { role: 'custom', text: 'CHISLE ACTIVE. Terse efficiency rules for this session.' },
    { role: 'assistant', text: 'hello fixture' },
    { role: 'user', text: 'Reply with exactly: second turn done' },
    { role: 'assistant', text: 'second turn done' },
    { role: 'user', text: 'Reply with exactly: after compaction' },
    { role: 'assistant', text: 'after compaction' },
  ])
  assert.ok(!messages.some((m) => m.text.includes('Reply with exactly: hello fixture')))
})

test('string and array content render; image blocks are ignored', () => {
  assert.deepEqual(buildSessionContext(fixture('content-shapes.jsonl')), [
    { role: 'user', text: 'plain string' },
    // pi contentText joins user text blocks with ""
    { role: 'user', text: 'ab' },
    { role: 'assistant', text: 'checking' },
    { role: 'assistantToolCalls', text: 'read(path="f")' },
    { role: 'toolResult', text: 'file contents' },
  ])
})

test('bashExecution entries render as user text; excluded runs are dropped', () => {
  assert.deepEqual(buildSessionContext(fixture('bash-execution.jsonl')), [
    { role: 'user', text: 'Check disk usage' },
    { role: 'user', text: 'Ran `df -h`\n```\nFilesystem Size\n```' },
    {
      role: 'user',
      text: 'Ran `sleep 60`\n```\npartial\n```\n\n(command cancelled)\n\n[Output truncated. Full output: /tmp/out.log]',
    },
    { role: 'user', text: 'Ran `failing`\n(no output)\n\nCommand exited with code 2' },
    { role: 'assistant', text: 'Done' },
  ])
})

test('thinking-only assistant blocks emit nothing', () => {
  const jsonl =
    '{"type":"session","version":3,"id":"s1","timestamp":"2026-01-01T00:00:00.000Z","cwd":"/repo"}\n' +
    '{"type":"message","id":"a1","parentId":null,"timestamp":"2026-01-01T00:00:01.000Z","message":{"role":"assistant","content":[{"type":"thinking","thinking":"silent plan"}]}}'
  assert.deepEqual(buildSessionContext(jsonl), [])
})

test('truncated bashExecution without fullOutputPath notes plain truncation', () => {
  const jsonl =
    '{"type":"session","version":3,"id":"s1","timestamp":"2026-01-01T00:00:00.000Z","cwd":"/repo"}\n' +
    '{"type":"message","id":"b1","parentId":null,"timestamp":"2026-01-01T00:00:01.000Z","message":{"role":"bashExecution","command":"tail","output":"partial","exitCode":0,"cancelled":false,"truncated":true,"timestamp":1767225601000}}'
  assert.deepEqual(buildSessionContext(jsonl), [
    { role: 'user', text: 'Ran `tail`\n```\npartial\n```\n\n[Output truncated]' },
  ])
})

test('truncated bashExecution with fullOutputError notes the save failure', () => {
  const jsonl =
    '{"type":"session","version":3,"id":"s1","timestamp":"2026-01-01T00:00:00.000Z","cwd":"/repo"}\n' +
    '{"type":"message","id":"b1","parentId":null,"timestamp":"2026-01-01T00:00:01.000Z","message":{"role":"bashExecution","command":"tail","output":"partial","exitCode":0,"cancelled":false,"truncated":true,"fullOutputError":"EACCES: permission denied","timestamp":1767225601000}}'
  assert.deepEqual(buildSessionContext(jsonl), [
    {
      role: 'user',
      text: 'Ran `tail`\n```\npartial\n```\n\n[Output truncated. Could not save the full output: EACCES: permission denied]',
    },
  ])
})

test('assistant thinking is dropped; only text and tool-call parts remain', () => {
  assert.deepEqual(buildSessionContext(fixture('assistant-rich.jsonl')), [
    { role: 'user', text: 'Hello world' },
    { role: 'assistant', text: "I'll start.\nReading now." },
    { role: 'assistantToolCalls', text: 'read(path="a.ts"); edit(path="a.ts", edits=2, tag="x")' },
    { role: 'toolResult', text: 'line1line2' },
  ])
})

test('context edits omit, replace, and latest edit per target wins', () => {
  assert.deepEqual(buildSessionContext(fixture('context-edit.jsonl')), [
    { role: 'user', text: 'latest wins' },
    { role: 'user', text: 'untouched' },
  ])
})

test('branch summary is included as a message; label contributes nothing', () => {
  assert.deepEqual(buildSessionContext(fixture('branch-summary.jsonl')), [
    { role: 'user', text: 'q' },
    {
      role: 'branchSummary',
      text: 'The following is a summary of a branch that this conversation came back from:\n\n<summary>\nbranch recap</summary>',
    },
    { role: 'assistant', text: 'a' },
  ])
})

test('leafIdFromJsonl returns the id of the last entry', async () => {
  const jsonl = fixture('basic.jsonl')
  assert.equal(leafIdFromJsonl(jsonl), 't1')
  assert.equal(await readSessionLeafId(fixturePath('basic.jsonl')), 't1')
})

test('leafIdFromJsonl on a header-only file returns undefined', () => {
  const header = fixture('basic.jsonl').split('\n')[0] as string
  assert.equal(leafIdFromJsonl(`${header}\n`), undefined)
  assert.equal(leafIdFromJsonl(''), undefined)
})
