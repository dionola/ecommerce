import { describe, expect, it } from 'vitest'

import { createTraceparent, traceIdFromTraceparent } from '../src/lib/trace'

describe('trace helpers', () => {
  it('creates a valid traceparent and matching trace id', () => {
    const { traceparent, traceId } = createTraceparent()

    expect(traceId).toMatch(/^[0-9a-f]{32}$/)
    expect(traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/)
    expect(traceIdFromTraceparent(traceparent)).toBe(traceId)
  })

  it('rejects malformed and zero traceparents', () => {
    expect(traceIdFromTraceparent(null)).toBeNull()
    expect(traceIdFromTraceparent('not-a-traceparent')).toBeNull()
    expect(traceIdFromTraceparent(`00-${'0'.repeat(32)}-${'a'.repeat(16)}-01`)).toBeNull()
    expect(traceIdFromTraceparent(`00-${'a'.repeat(32)}-${'0'.repeat(16)}-01`)).toBeNull()
    expect(traceIdFromTraceparent(`zz-${'a'.repeat(32)}-${'b'.repeat(16)}-01`)).toBeNull()
  })
})
