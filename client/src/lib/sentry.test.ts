import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const sentry = vi.hoisted(() => ({
  init: vi.fn(),
  captureException: vi.fn(),
  setTag: vi.fn(),
  browserTracingIntegration: vi.fn(() => ({ name: 'browserTracing' })),
}))

vi.mock('@sentry/react', () => ({
  init: sentry.init,
  captureException: sentry.captureException,
  setTag: sentry.setTag,
  browserTracingIntegration: sentry.browserTracingIntegration,
}))

import { captureException, initSentry, sentryEnabled, setTraceId } from './sentry'

describe('sentry helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('VITE_SENTRY_DSN', '')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('stays disabled without a DSN', () => {
    expect(sentryEnabled()).toBe(false)
    initSentry()
    captureException(new Error('boom'))
    setTraceId('a'.repeat(32))

    expect(sentry.init).not.toHaveBeenCalled()
    expect(sentry.captureException).not.toHaveBeenCalled()
    expect(sentry.setTag).not.toHaveBeenCalled()
  })

  it('initializes and forwards errors when a DSN is configured', () => {
    vi.stubEnv('VITE_SENTRY_DSN', 'https://public@example.com/1')
    vi.stubEnv('VITE_SENTRY_ENVIRONMENT', 'test')
    vi.stubEnv('VITE_SENTRY_TRACES_SAMPLE_RATE', '0.25')

    expect(sentryEnabled()).toBe(true)
    initSentry()
    captureException(new Error('boom'), { source: 'test' })
    setTraceId('b'.repeat(32))

    expect(sentry.init).toHaveBeenCalledWith(
      expect.objectContaining({
        dsn: 'https://public@example.com/1',
        environment: 'test',
        tracesSampleRate: 0.25,
        dataCollection: { userInfo: false },
      }),
    )
    expect(sentry.captureException).toHaveBeenCalledWith(expect.any(Error), {
      extra: { source: 'test' },
    })
    expect(sentry.setTag).toHaveBeenCalledWith('trace_id', 'b'.repeat(32))
  })
})
