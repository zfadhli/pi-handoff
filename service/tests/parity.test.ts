import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import {
  SessionManager,
  convertToLlm,
  serializeConversation,
} from '@earendil-works/pi-coding-agent'
import { buildSessionContext } from '../session-context.ts'
import { serializeMessages } from '../prompt.ts'

const fixturesDir = new URL('./fixtures/', import.meta.url)

test('service transcript is byte-identical to pi-coding-agent@1.10.0 on every fixture', () => {
  const names = readdirSync(fixturesDir)
    .filter((name) => name.endsWith('.jsonl'))
    .sort()
  assert.ok(names.length > 0, 'fixtures present')
  for (const name of names) {
    const path = fileURLToPath(new URL(name, fixturesDir))
    const piOutput = serializeConversation(
      convertToLlm(SessionManager.open(path).buildSessionProjection().messages),
    )
    const serviceOutput = serializeMessages(buildSessionContext(readFileSync(path, 'utf8')))
    assert.equal(serviceOutput, piOutput, `fixture ${name}`)
  }
})
