/**
 * Pure handoff helpers. Type-only imports so tests load this without pi's
 * extension alias resolution.
 */

import { promises as fsp } from 'node:fs'
import type { ExtensionCommandContext, SessionHeader } from '@earendil-works/pi-coding-agent'

export const SYSTEM_PROMPT = `You are a context transfer assistant. Given a conversation history and the user's goal for a new thread, generate a focused prompt that:

1. Summarizes relevant context from the conversation (decisions made, approaches taken, key findings)
2. Lists any relevant files that were discussed or modified
3. Clearly states the next task based on the user's goal
4. Is self-contained - the new thread should be able to proceed without the old conversation

Format your response as a prompt the user can send to start the new thread. Be concise but include all necessary context. Do not include any preamble like "Here's the prompt" - just output the prompt itself.

Example output format:
## Context
We've been working on X. Key decisions:
- Decision 1
- Decision 2

Files involved:
- path/to/file1.ts
- path/to/file2.ts

## Task
[Clear description of what to do next based on user's goal]`

export const SYSTEM_PROMPT_CONTEXT = `You are a context transfer assistant. Given a conversation history, generate a focused prompt that:

1. Summarizes relevant context from the conversation (decisions made, approaches taken, key findings)
2. Lists any relevant files that were discussed or modified
3. Is self-contained - the new thread should be able to proceed without the old conversation

Format your response as a prompt the user can send to start the new thread. Be concise but include all necessary context. Do not include any preamble like "Here's the prompt" - just output the prompt itself.

Example output format:
## Context
We've been working on X. Key decisions:
- Decision 1
- Decision 2

Files involved:
- path/to/file1.ts
- path/to/file2.ts`

const HEADER_CHUNK_SIZE = 64 * 1024

/**
 * Read and parse the first line of a session file (its SessionHeader entry).
 * Reads incrementally with node:fs only, so it works cross-platform. Returns
 * null on missing/unreadable files, empty files, and malformed JSON.
 */
export async function readSessionHeader(file: string): Promise<SessionHeader | null> {
  try {
    const handle = await fsp.open(file, 'r')
    try {
      const chunk = Buffer.alloc(HEADER_CHUNK_SIZE)
      const pieces: Buffer[] = []
      for (;;) {
        const { bytesRead } = await handle.read(chunk, 0, HEADER_CHUNK_SIZE, null)
        if (bytesRead === 0) break
        const newline = chunk.subarray(0, bytesRead).indexOf(0x0a)
        if (newline !== -1) {
          pieces.push(chunk.subarray(0, newline))
          break
        }
        pieces.push(Buffer.from(chunk.subarray(0, bytesRead)))
      }
      const line = Buffer.concat(pieces).toString('utf8')
      if (line.trim() === '') return null
      const parsed: unknown = JSON.parse(line)
      return typeof parsed === 'object' && parsed !== null ? (parsed as SessionHeader) : null
    } finally {
      await handle.close()
    }
  } catch {
    return null
  }
}

/** Current session file first, then each ancestor via its header's parentSession. */
export async function collectSessionChain(
  currentSessionFile: string | undefined,
  readHeader: (file: string) => Promise<SessionHeader | null>,
): Promise<string[]> {
  if (!currentSessionFile) return []
  const chain = [currentSessionFile]
  const seen = new Set(chain)
  let parent = (await readHeader(currentSessionFile))?.parentSession
  while (parent && !seen.has(parent)) {
    chain.push(parent)
    seen.add(parent)
    parent = (await readHeader(parent))?.parentSession
  }
  return chain
}

export function sessionHistorySection(chain: string[]): string {
  if (chain.length === 0) return ''
  return `\n\n## Session History\nPrevious sessions (most recent first):\n${chain
    .map((s, i) => `${i + 1}. ${s}`)
    .join('\n')}\n\nUse \`pi --session <path>\` to review any session if needed.`
}

type NewSessionOptions = NonNullable<Parameters<ExtensionCommandContext['newSession']>[0]>

/** Centralized generation-prompt builder: goal present → SYSTEM_PROMPT + goal template, else SYSTEM_PROMPT_CONTEXT + history only. */
export function handoffGeneration({
  goal,
  conversationText,
}: {
  goal: string | undefined
  conversationText: string
}): { systemPrompt: string; userContent: string } {
  if (goal !== undefined && goal.trim() !== '') {
    return {
      systemPrompt: SYSTEM_PROMPT,
      userContent: `## Conversation History\n\n${conversationText}\n\n## User's Goal for New Thread\n\n${goal}`,
    }
  }
  return {
    systemPrompt: SYSTEM_PROMPT_CONTEXT,
    userContent: `## Conversation History\n\n${conversationText}`,
  }
}

/** Pure constructor for the object passed to `ctx.newSession(...)` after a handoff. */
export function buildHandoffSession({
  parentSession,
  goal,
  prompt,
}: {
  parentSession: string | undefined
  goal?: string
  prompt: string
}): NewSessionOptions {
  return {
    parentSession,
    setup: async (sessionManager) => {
      sessionManager.appendCustomMessageEntry(
        'handoff',
        prompt,
        true,
        goal === undefined || goal.trim() === '' ? {} : { goal },
      )
    },
    withSession: async (replacementCtx) => {
      replacementCtx.ui.notify('Handoff ready. Type your next instruction.', 'info')
    },
  }
}
