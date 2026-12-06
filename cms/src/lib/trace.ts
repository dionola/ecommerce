import { randomBytes } from 'node:crypto'

/**
 * Creates a W3C traceparent plus its 32-hex trace id. The CMS sends both to the
 * agent so Langfuse, Sentry and the response header share one correlation id.
 */
export function createTraceparent(): { traceparent: string; traceId: string } {
  const traceId = randomBytes(16).toString('hex')
  const spanId = randomBytes(8).toString('hex')
  return { traceparent: `00-${traceId}-${spanId}-01`, traceId }
}

export function traceIdFromTraceparent(value: string | null | undefined): string | null {
  if (!value) return null
  const parts = value.trim().split('-')
  if (parts.length !== 4) return null
  const [version, traceId, spanId, flags] = parts
  const hex = /^[0-9a-f]+$/i
  if (version.length !== 2 || traceId.length !== 32 || spanId.length !== 16 || flags.length !== 2) {
    return null
  }
  if (!hex.test(version) || !hex.test(traceId) || !hex.test(spanId) || !hex.test(flags)) {
    return null
  }
  if (/^0+$/.test(traceId) || /^0+$/.test(spanId)) return null
  return traceId.toLowerCase()
}
