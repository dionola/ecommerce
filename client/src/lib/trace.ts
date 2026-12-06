/**
 * Generates a W3C traceparent for the agent request. The agent echoes the same
 * trace id in `x-trace-id`, so the browser console, Sentry and Langfuse line up.
 */
export function createTraceparent(): { traceparent: string; traceId: string } {
  const traceId = crypto.randomUUID().replace(/-/g, '')
  const spanId = crypto.randomUUID().replace(/-/g, '').slice(0, 16)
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
