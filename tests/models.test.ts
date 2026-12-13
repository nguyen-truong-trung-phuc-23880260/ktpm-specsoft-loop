import { afterEach, describe, expect, it, vi } from 'vitest'
import { getModel } from '@/config/models'

afterEach(() => vi.unstubAllEnvs())

describe('local model providers', () => {
  it.each([
    ['ollama/gemma4:12b', 'OLLAMA_BASE_URL', 'http://localhost:11434/v1'],
    ['strata/qwen4', 'STRATA_BASE_URL', 'http://127.0.0.1:8080/v1'],
  ])('%s goes to its own server', (id, urlVar, defaultUrl) => {
    vi.stubEnv('MODEL_OVERRIDE', id)
    vi.stubEnv(urlVar, '')
    expect(getModel('fast')).toEqual({ id, url: defaultUrl })
    vi.stubEnv(urlVar, 'http://other:1/v1')
    expect(getModel('fast')).toEqual({ id, url: 'http://other:1/v1' })
  })

  it('leaves a cloud model to Mastra', () => {
    vi.stubEnv('MODEL_OVERRIDE', 'anthropic/claude-haiku-5-5')
    expect(getModel('fast')).toBe('anthropic/claude-haiku-5-5')
  })
})
