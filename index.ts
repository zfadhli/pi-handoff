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
 * Post-switch UI work runs inside `newSession({ withSession })`: pre-replacement
 * `ctx` is invalidated after a session switch and throws on use. Generation uses
 * `ctx.modelRegistry.complete()`, and the branch is read through pi's 1.10
 * session projection so context edits and compaction are honored.
 */

import { type Message, uuidv7 } from '@earendil-works/pi-ai'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import {
  BorderedLoader,
  convertToLlm,
  serializeConversation,
} from '@earendil-works/pi-coding-agent'
import {
  buildHandoffSession,
  collectSessionChain,
  handoffGeneration,
  readSessionHeader,
  sessionHistorySection,
} from './logic.js'

export default function handoff(pi: ExtensionAPI): void {
  pi.registerCommand('handoff', {
    description: 'Transfer context to a new focused session',
    handler: async (args, ctx) => {
      if (ctx.mode !== 'tui') {
        ctx.ui.notify('handoff requires interactive mode', 'error')
        return
      }
      if (!ctx.model) {
        ctx.ui.notify('No model selected', 'error')
        return
      }
      const goal = args.trim() || undefined

      // pi 1.10 projection: honors context_edit replacements/omissions and compaction systemMessage.
      const messages = ctx.sessionManager.buildSessionProjection().messages
      if (messages.length === 0) {
        ctx.ui.notify('No conversation to hand off', 'error')
        return
      }

      const conversationText = serializeConversation(convertToLlm(messages))
      const currentSessionFile = ctx.sessionManager.getSessionFile()

      const sessionChain = await collectSessionChain(currentSessionFile, readSessionHeader)

      const result = await ctx.ui.custom<{ text: string | null; error?: string }>(
        (tui, theme, _kb, done) => {
          const loader = new BorderedLoader(tui, theme, 'Generating handoff prompt...')
          loader.onAbort = () => done({ text: null })

          const { systemPrompt, userContent } = handoffGeneration({ goal, conversationText })

          const doGenerate = async () => {
            const response = await ctx.modelRegistry.complete(
              ctx.model!,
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
              { signal: loader.signal, cacheRetention: 'none', sessionId: uuidv7() },
            )

            if (response.stopReason === 'aborted') return { text: null }
            if (response.stopReason === 'error') {
              return { text: null, error: response.errorMessage || 'Unknown error' }
            }

            const text = response.content
              .filter((c): c is { type: 'text'; text: string } => c.type === 'text')
              .map((c) => c.text)
              .join('\n')

            if (!text) {
              return {
                text: null,
                error: `No text in response. Stop reason: ${response.stopReason}, content types: ${response.content
                  .map((c) => c.type)
                  .join(', ')}`,
              }
            }
            return { text }
          }

          doGenerate().then(done, (err: unknown) =>
            done({ text: null, error: err instanceof Error ? err.message : String(err) }),
          )

          return loader
        },
      )

      if (result.error) {
        ctx.ui.notify(`Handoff failed: ${result.error}`, 'error')
        return
      }
      if (result.text === null) {
        ctx.ui.notify('Cancelled', 'info')
        return
      }

      const editedPrompt = await ctx.ui.editor(
        'Edit handoff prompt',
        result.text + sessionHistorySection(sessionChain),
      )
      if (editedPrompt === undefined) {
        ctx.ui.notify('Cancelled', 'info')
        return
      }

      pi.appendEntry('handoff', { goal, prompt: editedPrompt })

      // ctx is stale after the switch: post-switch UI work runs in withSession.
      const newSessionResult = await ctx.newSession(
        buildHandoffSession({ parentSession: currentSessionFile, goal, prompt: editedPrompt }),
      )

      if (newSessionResult.cancelled) {
        ctx.ui.notify('New session cancelled', 'info')
      }
    },
  })
}
