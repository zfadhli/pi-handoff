import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  createServiceModels,
  DEFAULT_PROVIDER,
  defaultAuthPath,
  defaultSettingsPath,
  readActiveModel,
  resolveModel,
} from '../models.ts'

async function fixtureAuthPath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'service-models-'))
  const authPath = join(dir, 'auth.json')
  await writeFile(authPath, JSON.stringify({ deepseek: { type: 'api_key', key: 'sk-test' } }))
  return authPath
}

async function fixtureSettingsPath(body: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'service-settings-'))
  const settingsPath = join(dir, 'settings.json')
  await writeFile(settingsPath, body)
  return settingsPath
}

function withEnv(name: string, value: string | undefined, fn: () => void): void {
  const prev = process.env[name]
  try {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
    fn()
  } finally {
    if (prev === undefined) delete process.env[name]
    else process.env[name] = prev
  }
}

test('defaultAuthPath respects PI_AUTH_FILE', () => {
  withEnv('PI_AUTH_FILE', '/tmp/custom-auth.json', () => {
    assert.equal(defaultAuthPath(), '/tmp/custom-auth.json')
  })
})

test('defaultAuthPath falls back to ~/.pi/agent/auth.json', () => {
  withEnv('PI_AUTH_FILE', undefined, () => {
    assert.ok(defaultAuthPath().endsWith(join('.pi', 'agent', 'auth.json')))
  })
})

test('defaultSettingsPath respects PI_SETTINGS_FILE', () => {
  withEnv('PI_SETTINGS_FILE', '/tmp/custom-settings.json', () => {
    assert.equal(defaultSettingsPath(), '/tmp/custom-settings.json')
  })
})

test('defaultSettingsPath respects PI_CODING_AGENT_DIR', () => {
  withEnv('PI_SETTINGS_FILE', undefined, () => {
    withEnv('PI_CODING_AGENT_DIR', '/tmp/custom-agent', () => {
      assert.equal(defaultSettingsPath(), join('/tmp/custom-agent', 'settings.json'))
    })
  })
})

test('defaultSettingsPath falls back to ~/.pi/agent/settings.json', () => {
  withEnv('PI_SETTINGS_FILE', undefined, () => {
    withEnv('PI_CODING_AGENT_DIR', undefined, () => {
      assert.ok(defaultSettingsPath().endsWith(join('.pi', 'agent', 'settings.json')))
    })
  })
})

test('service models register deepseek and opencode-go', async () => {
  const models = createServiceModels(await fixtureAuthPath())
  const ids = models.getProviders().map((p) => p.id)
  assert.ok(ids.includes('deepseek'))
  assert.ok(ids.includes('opencode-go'))
})

test('readActiveModel returns defaultProvider/defaultModel', async () => {
  const settingsPath = await fixtureSettingsPath(
    JSON.stringify({ defaultProvider: 'deepseek', defaultModel: 'deepseek-v4-pro' }),
  )
  assert.deepEqual(readActiveModel(settingsPath), {
    provider: 'deepseek',
    modelId: 'deepseek-v4-pro',
  })
})

test('readActiveModel returns undefined for a missing settings file', async () => {
  const settingsPath = join(tmpdir(), 'service-settings-missing-', 'settings.json')
  assert.equal(readActiveModel(settingsPath), undefined)
})

test('readActiveModel returns partial fields when only one setting is present', async () => {
  const providerOnly = await fixtureSettingsPath(JSON.stringify({ defaultProvider: 'deepseek' }))
  assert.deepEqual(readActiveModel(providerOnly), { provider: 'deepseek' })
  const emptyModel = await fixtureSettingsPath(
    JSON.stringify({ defaultProvider: 'deepseek', defaultModel: '' }),
  )
  assert.deepEqual(readActiveModel(emptyModel), { provider: 'deepseek' })
  const modelOnly = await fixtureSettingsPath(JSON.stringify({ defaultModel: 'deepseek-v4-pro' }))
  assert.deepEqual(readActiveModel(modelOnly), { modelId: 'deepseek-v4-pro' })
  const neither = await fixtureSettingsPath(
    JSON.stringify({ defaultProvider: '', defaultModel: 42 }),
  )
  assert.equal(readActiveModel(neither), undefined)
})

test('readActiveModel throws on malformed JSON naming the path', async () => {
  const settingsPath = await fixtureSettingsPath('{ not json')
  assert.throws(
    () => readActiveModel(settingsPath),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.ok(error.message.includes(settingsPath), 'error names the settings path')
      assert.match(error.message, /Invalid JSON/)
      return true
    },
  )
})

test('readActiveModel throws when settings JSON is not an object', async () => {
  for (const body of ['[1,2]', '"a string"', 'null', '42']) {
    const settingsPath = await fixtureSettingsPath(body)
    assert.throws(
      () => readActiveModel(settingsPath),
      (error: unknown) => {
        assert.ok(error instanceof Error)
        assert.ok(error.message.includes(settingsPath), 'error names the settings path')
        assert.match(error.message, /JSON object/)
        return true
      },
    )
  }
})

test('resolveModel uses the settings provider and model by default', async () => {
  const models = createServiceModels(await fixtureAuthPath())
  const settingsPath = await fixtureSettingsPath(
    JSON.stringify({ defaultProvider: 'opencode-go', defaultModel: 'deepseek-v4.1-flash' }),
  )
  assert.deepEqual(resolveModel(models, { settingsPath }), {
    provider: 'opencode-go',
    modelId: 'deepseek-v4.1-flash',
  })
})

test('resolveModel reads settings from PI_SETTINGS_FILE when no path is injected', async () => {
  const models = createServiceModels(await fixtureAuthPath())
  const settingsPath = await fixtureSettingsPath(
    JSON.stringify({ defaultProvider: 'deepseek', defaultModel: 'deepseek-flash' }),
  )
  withEnv('PI_SETTINGS_FILE', settingsPath, () => {
    assert.deepEqual(resolveModel(models), {
      provider: 'deepseek',
      modelId: 'deepseek-flash',
    })
  })
})

test('resolveModel explicit modelId overrides the settings model field by field', async () => {
  const models = createServiceModels(await fixtureAuthPath())
  const settingsPath = await fixtureSettingsPath(
    JSON.stringify({ defaultProvider: 'deepseek', defaultModel: 'deepseek-flash' }),
  )
  assert.deepEqual(resolveModel(models, { modelId: 'deepseek-v4-pro', settingsPath }), {
    provider: 'deepseek',
    modelId: 'deepseek-v4-pro',
  })
})

test('resolveModel keeps a settings provider when only defaultProvider is set', async () => {
  const models = createServiceModels(await fixtureAuthPath())
  const settingsPath = await fixtureSettingsPath(JSON.stringify({ defaultProvider: 'deepseek' }))
  assert.deepEqual(resolveModel(models, { modelId: 'deepseek-v4-pro', settingsPath }), {
    provider: 'deepseek',
    modelId: 'deepseek-v4-pro',
  })
})

test('resolveModel keeps a settings model when only defaultModel is set', async () => {
  const models = createServiceModels(await fixtureAuthPath())
  const settingsPath = await fixtureSettingsPath(
    JSON.stringify({ defaultModel: 'deepseek-v4-pro' }),
  )
  assert.deepEqual(resolveModel(models, { providerId: 'deepseek', settingsPath }), {
    provider: 'deepseek',
    modelId: 'deepseek-v4-pro',
  })
  assert.deepEqual(resolveModel(models, { settingsPath }), {
    provider: DEFAULT_PROVIDER,
    modelId: 'deepseek-v4-pro',
  })
})

test('resolveModel explicit providerId overrides the settings provider field by field', async () => {
  const models = createServiceModels(await fixtureAuthPath())
  const settingsPath = await fixtureSettingsPath(
    JSON.stringify({ defaultProvider: 'deepseek', defaultModel: 'deepseek-v4-pro' }),
  )
  assert.deepEqual(resolveModel(models, { providerId: 'opencode-go', settingsPath }), {
    provider: 'opencode-go',
    modelId: 'deepseek-v4-pro',
  })
})

test('resolveModel explicit values win without reading settings', async () => {
  const models = createServiceModels(await fixtureAuthPath())
  const settingsPath = await fixtureSettingsPath('{ not json')
  assert.deepEqual(
    resolveModel(models, {
      providerId: 'deepseek',
      modelId: 'deepseek-v4-pro',
      settingsPath,
    }),
    { provider: 'deepseek', modelId: 'deepseek-v4-pro' },
  )
})

test('resolveModel modelId alone falls back to DEFAULT_PROVIDER without settings', async () => {
  const models = createServiceModels(await fixtureAuthPath())
  const settingsPath = join(tmpdir(), 'service-settings-absent-', 'settings.json')
  assert.equal(DEFAULT_PROVIDER, 'opencode-go')
  assert.deepEqual(resolveModel(models, { modelId: 'deepseek-v4.1-flash', settingsPath }), {
    provider: 'opencode-go',
    modelId: 'deepseek-v4.1-flash',
  })
})

test('resolveModel errors with --model and the settings path when no model is resolvable', async () => {
  const models = createServiceModels(await fixtureAuthPath())
  const settingsPath = join(tmpdir(), 'service-settings-absent-', 'settings.json')
  assert.throws(
    () => resolveModel(models, { settingsPath }),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.ok(error.message.includes('--model'), 'error names --model')
      assert.ok(error.message.includes(settingsPath), 'error names the settings path')
      return true
    },
  )
})

test('resolveModel errors when the settings file has no defaultModel', async () => {
  const models = createServiceModels(await fixtureAuthPath())
  const settingsPath = await fixtureSettingsPath(JSON.stringify({ defaultProvider: 'opencode-go' }))
  assert.throws(
    () => resolveModel(models, { providerId: 'opencode-go', settingsPath }),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.ok(error.message.includes('--model'), 'error names --model')
      assert.ok(error.message.includes(settingsPath), 'error names the settings path')
      return true
    },
  )
})

test('resolveModel honors an explicit valid modelId', async () => {
  const models = createServiceModels(await fixtureAuthPath())
  const ids = models.getModels('deepseek').map((m) => m.id)
  assert.ok(ids.length > 0)
  assert.deepEqual(resolveModel(models, { providerId: 'deepseek', modelId: ids[0] }), {
    provider: 'deepseek',
    modelId: ids[0],
  })
})

test('resolveModel rejects an invalid modelId with a clear message', async () => {
  const models = createServiceModels(await fixtureAuthPath())
  assert.throws(
    () => resolveModel(models, { providerId: 'deepseek', modelId: 'no-such-model' }),
    /no-such-model/,
  )
})

test('unknown provider id throws and lists available provider ids', async () => {
  const models = createServiceModels(await fixtureAuthPath())
  assert.throws(() => resolveModel(models, { providerId: 'nope', modelId: 'x' }), /nope/)
  assert.throws(() => resolveModel(models, { providerId: 'nope', modelId: 'x' }), /deepseek/)
  assert.throws(() => resolveModel(models, { providerId: 'nope', modelId: 'x' }), /opencode-go/)
  assert.throws(() => resolveModel(models, { providerId: 'nope', modelId: 'x' }), /built-in/)
})

test('settings provider that is unregistered throws and lists available provider ids', async () => {
  const models = createServiceModels(await fixtureAuthPath())
  const settingsPath = await fixtureSettingsPath(
    JSON.stringify({ defaultProvider: 'nope', defaultModel: 'x' }),
  )
  assert.throws(() => resolveModel(models, { settingsPath }), /nope/)
  assert.throws(() => resolveModel(models, { settingsPath }), /Available providers/)
  assert.throws(() => resolveModel(models, { settingsPath }), /deepseek/)
  assert.throws(() => resolveModel(models, { settingsPath }), /opencode-go/)
})

test('settings model unknown for the provider throws and lists available models', async () => {
  const models = createServiceModels(await fixtureAuthPath())
  const settingsPath = await fixtureSettingsPath(
    JSON.stringify({ defaultProvider: 'deepseek', defaultModel: 'no-such-model' }),
  )
  assert.throws(
    () => resolveModel(models, { settingsPath }),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /no-such-model/)
      assert.match(error.message, /Available models/)
      assert.ok(error.message.includes('deepseek-flash'), 'lists a real deepseek model')
      return true
    },
  )
})
