/**
 * Pure handoff helpers. Type-only imports so tests load this without pi's
 * extension alias resolution.
 */

import { promises as fsp } from 'node:fs'
import type { ThinkingLevel } from '@earendil-works/pi-ai'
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
type ReplacedSessionContext = Parameters<NonNullable<NewSessionOptions['withSession']>>[0]

export type HandoffGenerationOutcome =
  | { status: 'ok'; text: string }
  | { status: 'cancelled' }
  | { status: 'error'; message: string }

/** Structural shape of a pi-ai assistant response, for outcome classification. */
export interface HandoffResponseLike {
  stopReason: string
  errorMessage?: string | null
  content: ReadonlyArray<{ type: string; text?: string | null }>
}

/**
 * Classify a generation response: aborted -> cancelled, error -> error with
 * errorMessage, length -> truncated error, otherwise text blocks joined with
 * '\n'; no text (e.g. thinking-only) -> error naming stop reason and content types.
 */
export function handoffResponseOutcome(response: HandoffResponseLike): HandoffGenerationOutcome {
  if (response.stopReason === 'aborted') return { status: 'cancelled' }
  if (response.stopReason === 'error') {
    return { status: 'error', message: response.errorMessage || 'Unknown error' }
  }
  if (response.stopReason === 'length') {
    return {
      status: 'error',
      message:
        'Response was truncated (stop reason: length). Retry the handoff or use a model with a larger output limit.',
    }
  }
  const text = response.content
    .filter(
      (c): c is { type: 'text'; text: string } => c.type === 'text' && typeof c.text === 'string',
    )
    .map((c) => c.text)
    .join('\n')
  if (!text) {
    return {
      status: 'error',
      message: `No text in response. Stop reason: ${response.stopReason}, content types: ${response.content
        .map((c) => c.type)
        .join(', ')}`,
    }
  }
  return { status: 'ok', text }
}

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

export const GOAL_START_PROMPT = 'Proceed with the task described in the handoff above.'

/** Minimum retained conversation size when truncating a long transcript. */
export const MIN_RETAINED_CONVERSATION_CHARS = 256

const omittedMarker = (omittedChars: number): string =>
  `[... earlier conversation omitted to fit the model context window: ${omittedChars} characters ...]\n\n`

/** Advance a slice start off a lone low surrogate so a pair is never split. */
function surrogateSafeStart(text: string, start: number): number {
  const code = text.charCodeAt(start)
  return code >= 0xdc00 && code <= 0xdfff ? start + 1 : start
}

export type PrepareHandoffResult =
  | { systemPrompt: string; userContent: string; truncated: boolean; omittedChars: number }
  | { error: string }

/**
 * Fit the handoff prompt into `contextWindow - reserve` tokens, reserving
 * `min(maxOutputTokens || 4096, 8192)` for the response. Returns the prompt
 * unchanged when it fits; otherwise the largest conversation suffix that fits
 * after an explicit omission marker. The marker's character count is measured
 * from the actual retained tail, so it never oscillates against its own length.
 */
export function prepareHandoffGeneration({
  goal,
  conversationText,
  contextWindow,
  maxOutputTokens,
  estimateText,
}: {
  goal: string | undefined
  conversationText: string
  contextWindow: number
  maxOutputTokens: number | undefined
  estimateText: (text: string) => number
}): PrepareHandoffResult {
  const reserve = Math.min(maxOutputTokens || 4096, 8192)
  const budget = contextWindow - reserve
  const fit = (text: string): { systemPrompt: string; userContent: string; tokens: number } => {
    const built = handoffGeneration({ goal, conversationText: text })
    return {
      ...built,
      tokens: estimateText(built.systemPrompt) + estimateText(built.userContent),
    }
  }
  const tooSmall = (reason: string): { error: string } => ({
    error: `Context window too small for this handoff (model context window: ${contextWindow} tokens, ${reserve} reserved for output): ${reason}. Shorten the session or use a model with a larger context window.`,
  })

  const full = fit(conversationText)
  if (full.tokens <= budget) {
    return {
      systemPrompt: full.systemPrompt,
      userContent: full.userContent,
      truncated: false,
      omittedChars: 0,
    }
  }

  const requiredMin = Math.min(MIN_RETAINED_CONVERSATION_CHARS, conversationText.length)
  // Largest retained tail (k chars) whose marker-prefixed payload fits.
  let lo = Math.max(1, requiredMin)
  let hi = conversationText.length
  let best: { systemPrompt: string; userContent: string; omittedChars: number } | null = null
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const start = surrogateSafeStart(conversationText, conversationText.length - mid)
    const built = fit(omittedMarker(start) + conversationText.slice(start))
    if (built.tokens <= budget) {
      best = {
        systemPrompt: built.systemPrompt,
        userContent: built.userContent,
        omittedChars: start,
      }
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }

  if (!best) {
    return tooSmall(
      `cannot retain the required minimum of ${requiredMin} characters of conversation`,
    )
  }
  return { ...best, truncated: true }
}

/** Levels accepted by the `handoff-thinking` flag; `off` omits `reasoning` entirely. */
export const HANDOFF_THINKING_LEVELS = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const
export type HandoffThinkingLevel = (typeof HANDOFF_THINKING_LEVELS)[number]
export const DEFAULT_HANDOFF_THINKING: HandoffThinkingLevel = 'off'

// NOTE: a model with thinkingLevelMap.off === null only refuses an explicit
// "off"; when `reasoning` is omitted the provider may still apply its default
// thinking, so `off` is best-effort.
// NOTE: a missing thinkingLevelMap entry for a level is allowed and falls back
// to the provider's default mapping; only an explicit null rejects locally.

export function resolveHandoffThinking(
  raw: unknown,
): { level: HandoffThinkingLevel } | { error: string } {
  if (raw === undefined) return { level: DEFAULT_HANDOFF_THINKING }
  if (typeof raw === 'string' && (HANDOFF_THINKING_LEVELS as readonly string[]).includes(raw)) {
    return { level: raw as HandoffThinkingLevel }
  }
  return {
    error: `Invalid handoff-thinking value ${JSON.stringify(raw) ?? String(raw)}. Allowed levels: ${HANDOFF_THINKING_LEVELS.join(', ')}.`,
  }
}

/** Structural model shape needed to decide thinking support. */
export interface HandoffModelThinkingShape {
  reasoning?: boolean
  thinkingLevelMap?: Record<string, string | null>
}

export function resolveHandoffReasoning(
  level: HandoffThinkingLevel,
  model: HandoffModelThinkingShape,
): { reasoning?: ThinkingLevel } | { error: string } {
  if (level === DEFAULT_HANDOFF_THINKING) return {}
  if (model.reasoning === false) {
    return {
      error: `Model does not support thinking; handoff-thinking '${level}' is unavailable. Use 'off'.`,
    }
  }
  if (model.thinkingLevelMap?.[level] === null) {
    return {
      error: `Model does not support thinking level '${level}'. Pick another level or use 'off'.`,
    }
  }
  return { reasoning: level as ThinkingLevel }
}

/** Minimum pi runtime version providing the APIs this extension relies on. */
export const MIN_PI_VERSION = '1.10.0'

function compareNumericVersions(a: string, b: string): number {
  const parse = (v: string) => v.split('.').map((part) => Number.parseInt(part, 10) || 0)
  const pa = parse(a)
  const pb = parse(b)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) return diff < 0 ? -1 : 1
  }
  return 0
}

/**
 * Runtime pi compatibility check: capability presence first, then version.
 * Missing APIs fail even when a version string claims to be new enough.
 */
export function piCompatibilityError(
  version: string | undefined,
  capabilities: Record<string, unknown>,
): string | undefined {
  const missing = Object.entries(capabilities)
    .filter(([, value]) => value === undefined || value === null)
    .map(([name]) => name)
  if (missing.length > 0) {
    return `handoff requires pi >= ${MIN_PI_VERSION}; missing required API: ${missing.join(', ')}.`
  }
  if (version !== undefined && compareNumericVersions(version, MIN_PI_VERSION) < 0) {
    return `handoff requires pi >= ${MIN_PI_VERSION}; found pi ${version}.`
  }
  return undefined
}

/** Structural sessionManager check: pi 1.10 session projection API presence. */
export function sessionProjectionCompatibilityError(sessionManager: unknown): string | undefined {
  const build = (sessionManager as { buildSessionProjection?: unknown } | null | undefined)
    ?.buildSessionProjection
  if (typeof build !== 'function') {
    return `handoff requires pi >= ${MIN_PI_VERSION}; missing required API: sessionManager.buildSessionProjection.`
  }
  return undefined
}

/** Data written to the parent session's `handoff` audit entry after a successful switch. */
export interface HandoffAuditData {
  goal: string | undefined
  prompt: string
  newSessionFile: string | undefined
}

/** Pure constructor for the object passed to `ctx.newSession(...)` after a handoff. */
export function buildHandoffSession({
  parentSession,
  goal,
  prompt,
  onSwitched,
}: {
  parentSession: string | undefined
  goal?: string
  prompt: string
  onSwitched?: (ctx: ReplacedSessionContext, data: HandoffAuditData) => void | Promise<void>
}): NewSessionOptions {
  const hasGoal = goal !== undefined && goal.trim() !== ''
  return {
    parentSession,
    setup: async (sessionManager) => {
      sessionManager.appendCustomMessageEntry('handoff', prompt, true, hasGoal ? { goal } : {})
    },
    withSession: async (replacementCtx) => {
      if (hasGoal) {
        replacementCtx.ui.setEditorText(GOAL_START_PROMPT)
        replacementCtx.ui.notify('Press Enter to start the goal.', 'info')
      } else {
        replacementCtx.ui.notify('Handoff ready. Type your next instruction.', 'info')
      }
      await onSwitched?.(replacementCtx, {
        goal,
        prompt,
        newSessionFile: replacementCtx.sessionManager.getSessionFile(),
      })
    },
  }
}
