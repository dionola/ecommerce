import { describe, expect, it } from 'vitest'

import { sanitize } from '../src/lib/sanitize'
import { slugify } from '../src/lib/slugify'

describe('slugify', () => {
  it('normalizes accents, spaces and punctuation', () => {
    expect(slugify('  Capiz Pendant — Natural  ')).toBe('capiz-pendant-natural')
    expect(slugify('Café & Bar')).toBe('cafe-bar')
  })

  it('truncates long titles', () => {
    expect(slugify('a'.repeat(120))).toHaveLength(80)
  })
})

describe('sanitize', () => {
  it('removes secret-like fields recursively', () => {
    const value = sanitize({
      email: 'owner@example.com',
      password: 'secret',
      nested: { apiKey: 'key', token: 'token', safe: true },
      items: [{ authorization: 'Bearer x', name: 'ok' }],
    })
    expect(value).toEqual({
      email: 'owner@example.com',
      nested: { safe: true },
      items: [{ name: 'ok' }],
    })
  })

  it('leaves primitives and arrays intact', () => {
    expect(sanitize([1, 'two', null])).toEqual([1, 'two', null])
  })
})
