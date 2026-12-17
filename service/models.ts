import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createModels, type Models, type MutableModels } from '@earendil-works/pi-ai'
import { deepseekProvider } from '@earendil-works/pi-ai/providers/deepseek'
import { opencodeGoProvider } from '@earendil-works/pi-ai/providers/opencode-go'
import { JsonFileCredentialStore } from './auth-store.ts'

export const DEFAULT_PROVIDER = 'opencode-go'

const builtinProviderFactories = [deepseekProvider, opencodeGoProvider]

export function defaultAuthPath(): string {
  const override = process.env.PI_AUTH_FILE
  if (override) return override
  return join(homedir(), '.pi', 'agent', 'auth.json')
}

export function defaultSettingsPath(): string {
  const override = process.env.PI_SETTINGS_FILE
  if (override) return override
  return join(process.env.PI_CODING_AGENT_DIR || join(homedir(), '.pi', 'agent'), 'settings.json')
}

export function createServiceModels(authPath = defaultAuthPath()): MutableModels {
  const models = createModels({ credentials: new JsonFileCredentialStore(authPath) })
  for (const factory of builtinProviderFactories) models.setProvider(factory())
  return models
}

export function readActiveModel(
  settingsPath: string,
): { provider?: string; modelId?: string } | undefined {
  let raw: string
  try {
    raw = readFileSync(settingsPath, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(
      `Invalid JSON in settings file ${settingsPath}: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
    throw new Error(`Settings file ${settingsPath} must contain a JSON object`)
  const settings = parsed as { defaultProvider?: unknown; defaultModel?: unknown }
  const active: { provider?: string; modelId?: string } = {}
  if (typeof settings.defaultProvider === 'string' && settings.defaultProvider !== '')
    active.provider = settings.defaultProvider
  if (typeof settings.defaultModel === 'string' && settings.defaultModel !== '')
    active.modelId = settings.defaultModel
  return active.provider === undefined && active.modelId === undefined ? undefined : active
}

export function resolveModel(
  models: Models,
  options: { providerId?: string; modelId?: string; settingsPath?: string } = {},
): { provider: string; modelId: string } {
  const settingsPath = options.settingsPath ?? defaultSettingsPath()
  const active =
    options.providerId === undefined || options.modelId === undefined
      ? readActiveModel(settingsPath)
      : undefined
  const providerId = options.providerId ?? active?.provider ?? DEFAULT_PROVIDER
  const modelId = options.modelId ?? active?.modelId
  if (modelId === undefined)
    throw new Error(
      `No model selected: pass --model <id> (and --provider <id>) or set defaultProvider/defaultModel in ${settingsPath}`,
    )
  if (!models.getProvider(providerId)) {
    const available = models.getProviders().map((p) => p.id)
    throw new Error(
      `Unknown provider '${providerId}': only built-in pi-ai providers are supported. Available providers: ${available.join(', ') || '(none)'}`,
    )
  }
  const availableModels = models.getModels(providerId)
  if (!models.getModel(providerId, modelId)) {
    throw new Error(
      `Unknown model '${modelId}' for provider '${providerId}'. Available models: ${availableModels.map((m) => m.id).join(', ') || '(none)'}`,
    )
  }
  return { provider: providerId, modelId }
}
