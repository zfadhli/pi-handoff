/**
 * Handoff extension - transfer context to a new focused session.
 *
 * Instead of compacting (lossy), handoff summarizes what matters for the next
 * task into a self-contained prompt, links the parent-session chain for full
 * recovery, and starts a new session with the prompt as an editable draft.
 *
 * Usage:
 *   /handoff now implement this for teams as well
 *   /handoff execute phase one of the plan
 *
 * Thin pi adapter over ./handler.ts: wiring only (registerCommand, default
 * deps, BorderedLoader generation via `ctx.modelRegistry.streamSimple()`). All
 * command logic lives in handler.ts and pure helpers in logic.ts. Post-switch
 * UI work runs inside `newSession({ withSession })`: pre-replacement `ctx` is
 * invalidated after a session switch and throws on use. The branch is read
 * through pi's 1.10 session projection so context edits and compaction are
 * honored.
 */

import { type Message, uuidv7 } from '@earendil-works/pi-ai'
import * as piAgent from '@earendil-works/pi-coding-agent'
import type { HandoffDeps, HandoffGenerateInput } from './handler.ts'
import { runHandoffCommand } from './handler.ts'
import {
  DEFAULT_HANDOFF_THINKING,
  type HandoffGenerationOutcome,
  HANDOFF_THINKING_LEVELS,
  handoffResponseOutcome,
  piCompatibilityError,
  readSessionHeader,
} from './logic.ts'

const defaultDeps: HandoffDeps = {
  generate: ({ ctx, model, systemPrompt, userContent, reasoning }: HandoffGenerateInput) =>
    ctx.ui.custom<HandoffGenerationOutcome>((tui, theme, _kb, done) => {
      let settled = false
      const finish = (outcome: HandoffGenerationOutcome): void => {
        if (settled) return
        settled = true
        done(outcome)
      }
      const loader = new piAgent.BorderedLoader(tui, theme, 'Generating handoff prompt...')
      loader.onAbort = () => finish({ status: 'cancelled' })

      const doGenerate = async (): Promise<HandoffGenerationOutcome> => {
        const response = await ctx.modelRegistry
          .streamSimple(
            model,
            {
              systemPrompt,
              messages: [
                {
                  role: 'user',
                  content: [
                    {
                      type: 'text',
                      text: userContent,
                    },
                  ],
                  timestamp: Date.now(),
                } satisfies Message,
              ],
            },
            {
              signal: loader.signal,
              cacheRetention: 'none',
              sessionId: uuidv7(),
              ...(reasoning ? { reasoning } : {}),
            },
          )
          .result()
        return handoffResponseOutcome(response)
      }

      doGenerate().then(finish, (err: unknown) =>
        finish({ status: 'error', message: err instanceof Error ? err.message : String(err) }),
      )

      return loader
    }),
  convertToLlm: piAgent.convertToLlm,
  serializeConversation: piAgent.serializeConversation,
  readHeader: readSessionHeader,
  estimateTextTokens: (text) =>
    piAgent.estimateTokens({
      role: 'user',
      content: text,
      timestamp: 0,
    } as Parameters<typeof piAgent.estimateTokens>[0]),
  appendAuditEntry: (sessionFile, data) => {
    piAgent.SessionManager.open(sessionFile).appendCustomEntry('handoff', data)
  },
}

export default function handoff(pi: piAgent.ExtensionAPI): void {
  const compatError = piCompatibilityError(piAgent.VERSION, {
    BorderedLoader: piAgent.BorderedLoader,
    convertToLlm: piAgent.convertToLlm,
    serializeConversation: piAgent.serializeConversation,
    estimateTokens: piAgent.estimateTokens,
    SessionManager: piAgent.SessionManager,
  })
  if (compatError) throw new Error(compatError)

  pi.registerFlag('handoff-thinking', {
    type: 'string',
    default: DEFAULT_HANDOFF_THINKING,
    description: `Thinking level for handoff generation (${HANDOFF_THINKING_LEVELS.join(', ')})`,
  })
  pi.registerCommand('handoff', {
    description: 'Transfer context to a new focused session',
    handler: (args, ctx) =>
      runHandoffCommand(args, ctx, defaultDeps, pi.getFlag('handoff-thinking')),
  })
}
