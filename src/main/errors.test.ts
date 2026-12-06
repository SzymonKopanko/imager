import { describe, expect, it } from 'vitest'
import {
  envelope,
  expandFailure,
  generationFailure,
  guard,
  redact,
  settingsFailure,
  validationFailure,
  visionFailure,
} from './errors'
import type { ErrorEnvelope } from 'treasure-bin/src/err/index.ts'

function jsonOf(e: ErrorEnvelope): string {
  return JSON.stringify(e)
}

describe('ERR-A001 — no internals in user text', () => {
  const failures: ErrorEnvelope[] = [
    generationFailure(new TypeError('fetch failed: ECONNREFUSED 127.0.0.1:8188')),
    generationFailure(new Error('queue prompt failed: 400 {"error":"bad workflow"}')),
    generationFailure(new Error('generation failed in ComfyUI')),
    generationFailure(new Error('generation completed without images')),
    generationFailure(new Error('generation timeout')),
    visionFailure(new Error('connect ECONNREFUSED'), 'ollama'),
    expandFailure(new Error('fetch failed')),
    settingsFailure(new Error('EACCES: permission denied, open settings.json')),
    validationFailure('inputImage'),
  ]

  it.each(failures.map((f) => [f.code, f] as const))('%s never leaks internals into message_for_user', (_code, f) => {
    expect(f.message_for_user).not.toMatch(/http|:\/\/|\d{3}|Error:|ECONN|EACCES|127\.0\.0\.1|localhost|json/i)
    expect(f.message_for_user.length).toBeGreaterThan(0)
  })

  it('a network failure maps to a dependency envelope with a stable code', () => {
    const f = generationFailure(new TypeError('fetch failed'))
    expect(f.code).toBe('IMAGER_COMFY_UNREACHABLE')
    expect(f.category).toBe('dependency')
  })
})

describe('ERR-A002 — correlation id survives hops', () => {
  it('nested causes carry the outer correlation id', () => {
    const inner = envelope({
      code: 'IMAGER_GENERATION_FAILED',
      category: 'permanent',
      messageForUser: 'ComfyUI nie zdołał wygenerować obrazu.',
      messageForDev: 'inner',
      cause: new Error('boom'),
    })
    const outer = envelope({
      code: 'IMAGER_UNKNOWN',
      category: 'unknown',
      messageForUser: 'Coś poszło nie tak.',
      messageForDev: 'outer',
      cause: inner,
    })
    expect(outer.correlation_id).not.toBe('')
    expect(outer.cause?.correlation_id).toBe(outer.correlation_id)
  })

  it('every guard failure carries exactly one correlation id', async () => {
    const res = await guard(() => {
      throw new Error('queue prompt failed: 400')
    }, generationFailure)
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error.correlation_id.length).toBeGreaterThan(10)
  })
})

describe('ERR-A003 — allow-listed details only', () => {
  it('drops unknown keys and marks the envelope redacted', () => {
    const f = envelope(
      {
        code: 'IMAGER_GENERATION_FAILED',
        category: 'permanent',
        messageForUser: 'Generowanie nie powiodło się.',
        messageForDev: 'generation failed',
        details: { steps: 8, url: 'http://127.0.0.1:8188/prompt' },
      },
      ['steps'],
    )
    expect(f.details?.steps).toBe(8)
    expect(f.details?.url).toBeUndefined()
    expect(f.details?.redacted).toBe(true)
  })
})

describe('ERR-A005 — no token shapes survive into the envelope', () => {
  it('redacts key and token shapes from the dev message', () => {
    const f = visionFailure(new Error('401 sk-abc123XYZ789000 not allowed'), 'deepseek')
    expect(jsonOf(f)).not.toMatch(/sk-[A-Za-z0-9_-]{6,}/)
    expect(jsonOf(f)).not.toMatch(/Bearer\s/)
    expect(redact('klucz sk-abc123XYZ789000')).toContain('[redacted]')
  })

  it('retry advice stays non-retryable for non-idempotent actions', () => {
    const f = envelope({
      code: 'IMAGER_GENERATION_TIMEOUT',
      category: 'transient',
      messageForUser: 'Generowanie trwa zbyt długo.',
      messageForDev: 'timeout',
      retry: { retryable: true },
    })
    expect(f.retry.retryable).toBe(false)
  })
})

describe('ERR-A007 — cause chains stop before redaction', () => {
  it('bounds the cause chain at three nested causes', () => {
    let current: ErrorEnvelope = envelope({
      code: 'IMAGER_GENERATION_FAILED',
      category: 'permanent',
      messageForUser: 'Generowanie nie powiodło się.',
      messageForDev: 'level 0',
    })
    for (let i = 0; i < 5; i++) {
      current = envelope({
        code: 'IMAGER_UNKNOWN',
        category: 'unknown',
        messageForUser: 'Coś poszło nie tak.',
        messageForDev: `level ${i + 1}`,
        cause: current,
      })
    }
    let depth = 0
    for (let c = current.cause; c; c = c.cause) depth++
    expect(depth).toBeLessThanOrEqual(3)
  })
})
