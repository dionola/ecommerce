import * as Sentry from '@sentry/react'

export function sentryEnabled(): boolean {
  return Boolean(import.meta.env.VITE_SENTRY_DSN)
}

export function initSentry(): void {
  if (!sentryEnabled()) return
  Sentry.init({
    dsn: import.meta.env.VITE_SENTRY_DSN,
    environment: import.meta.env.VITE_SENTRY_ENVIRONMENT || import.meta.env.MODE,
    tracesSampleRate: Number(import.meta.env.VITE_SENTRY_TRACES_SAMPLE_RATE || 0.1),
    dataCollection: { userInfo: false },
    integrations: [Sentry.browserTracingIntegration()],
  })
}

export function captureException(error: unknown, context?: Record<string, unknown>): void {
  if (!sentryEnabled()) return
  Sentry.captureException(error, context ? { extra: context } : undefined)
}

export function setTraceId(traceId: string): void {
  if (!sentryEnabled()) return
  Sentry.setTag('trace_id', traceId)
}
