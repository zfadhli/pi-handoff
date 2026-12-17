/**
 * Handoff command orchestration: guard checks, projection read, conversation
 * serialization, chain collection, prompt generation, editor review, and
 * newSession/audit wiring. pi imports are type-only so tests can load this
 * module without pi at runtime; runtime behavior comes from ./logic.ts and
 * injected deps.
 */

import type { ThinkingLevel } from '@earendil-works/pi-ai'
import type { ExtensionCommandContext, SessionHeader } from '@earendil-works/pi-coding-agent'
import {
  buildHandoffSession,
  collectSessionChain,
  type HandoffAuditData,
  type HandoffGenerationOutcome,
  prepareHandoffGeneration,
  resolveHandoffReasoning,
  resolveHandoffThinking,
  sessionHistorySection,
  sessionProjectionCompatibilityError,
} from './logic.ts'

type ConvertToLlm = typeof import('@earendil-works/pi-coding-agent').convertToLlm
type SerializeConversation = typeof import('@earendil-works/pi-coding-agent').serializeConversation

export interface HandoffGenerateInput {
  ctx: ExtensionCommandContext
  model: NonNullable<ExtensionCommandContext['model']>
  systemPrompt: string
  userContent: string
  reasoning?: ThinkingLevel
}

export interface HandoffDeps {
  generate(input: HandoffGenerateInput): Promise<HandoffGenerationOutcome>
  convertToLlm: ConvertToLlm
  serializeConversation: SerializeConversation
  readHeader(file: string): Promise<SessionHeader | null>
  appendAuditEntry(sessionFile: string, data: HandoffAuditData): void | Promise<void>
  estimateTextTokens(text: string): number
}

export async function runHandoffCommand(
  args: string,
  ctx: ExtensionCommandContext,
  deps: HandoffDeps,
  thinkingValue?: unknown,
): Promise<void> {
  if (ctx.mode !== 'tui') {
    ctx.ui.notify('handoff requires interactive mode', 'error')
    return
  }
  if (!ctx.model) {
    ctx.ui.notify('No model selected', 'error')
    return
  }
  const goal = args.trim() || undefined

  const projectionError = sessionProjectionCompatibilityError(ctx.sessionManager)
  if (projectionError) {
    ctx.ui.notify(projectionError, 'error')
    return
  }

  const thinking = resolveHandoffThinking(thinkingValue)
  if ('error' in thinking) {
    ctx.ui.notify(thinking.error, 'error')
    return
  }
  const reasoningResult = resolveHandoffReasoning(thinking.level, ctx.model)
  if ('error' in reasoningResult) {
    ctx.ui.notify(reasoningResult.error, 'error')
    return
  }

  // pi 1.10 projection: honors context_edit replacements/omissions and compaction systemMessage.
  const messages = ctx.sessionManager.buildSessionProjection().messages
  if (messages.length === 0) {
    ctx.ui.notify('No conversation to hand off', 'error')
    return
  }

  const conversationText = deps.serializeConversation(deps.convertToLlm(messages))
  const currentSessionFile = ctx.sessionManager.getSessionFile()

  const sessionChain = await collectSessionChain(currentSessionFile, deps.readHeader)

  const prepared = prepareHandoffGeneration({
    goal,
    conversationText,
    contextWindow: ctx.model.contextWindow,
    maxOutputTokens: ctx.model.maxTokens,
    estimateText: deps.estimateTextTokens,
  })
  if ('error' in prepared) {
    ctx.ui.notify(`Handoff failed: ${prepared.error}`, 'error')
    return
  }
  if (prepared.truncated) {
    ctx.ui.notify(
      `Handoff input truncated: omitted ${prepared.omittedChars} earlier characters.`,
      'warning',
    )
  }
  const outcome = await deps.generate({
    ctx,
    model: ctx.model,
    systemPrompt: prepared.systemPrompt,
    userContent: prepared.userContent,
    ...(reasoningResult.reasoning ? { reasoning: reasoningResult.reasoning } : {}),
  })

  if (outcome.status === 'error') {
    ctx.ui.notify(`Handoff failed: ${outcome.message}`, 'error')
    return
  }
  if (outcome.status === 'cancelled') {
    ctx.ui.notify('Cancelled', 'info')
    return
  }

  const editedPrompt = await ctx.ui.editor(
    'Edit handoff prompt',
    outcome.text + sessionHistorySection(sessionChain),
  )
  if (editedPrompt === undefined) {
    ctx.ui.notify('Cancelled', 'info')
    return
  }

  // ctx is stale after the switch: post-switch UI work runs in withSession.
  // Audit runs there too, so a cancelled or throwing newSession writes nothing.
  const newSessionResult = await ctx.newSession(
    buildHandoffSession({
      parentSession: currentSessionFile,
      goal,
      prompt: editedPrompt,
      onSwitched: async (replacementCtx, data) => {
        if (currentSessionFile === undefined) return
        try {
          await deps.appendAuditEntry(currentSessionFile, data)
        } catch (err) {
          replacementCtx.ui.notify(
            `Handoff audit failed: ${err instanceof Error ? err.message : String(err)}`,
            'warning',
          )
        }
      },
    }),
  )

  if (newSessionResult.cancelled) {
    ctx.ui.notify('New session cancelled', 'info')
  }
}
