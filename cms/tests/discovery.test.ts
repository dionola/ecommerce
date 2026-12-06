import { describe, expect, it } from 'vitest'

import { buildSimilarQuery } from '../src/search/discovery'
import { parseNaturalLanguageFilters } from '../src/search/nlFilters'

describe('natural-language filters', () => {
  it('extracts price, stock and sort phrases', () => {
    const filters = parseNaturalLanguageFilters(
      'cheapest lamp under 500 in stock',
    )

    expect(filters.query).toBe('lamp')
    expect(filters.maxPriceCentavos).toBe(50000)
    expect(filters.inStock).toBe(true)
    expect(filters.sort).toBe('price-asc')
  })

  it('handles minimum price and newest', () => {
    const filters = parseNaturalLanguageFilters('over PHP 1,000 newest')

    expect(filters.query).toBe('')
    expect(filters.minPriceCentavos).toBe(100000)
    expect(filters.sort).toBe('newest')
  })

  it('leaves a normal query alone', () => {
    expect(parseNaturalLanguageFilters('abaca basket')).toEqual({
      query: 'abaca basket',
    })
  })
})

describe('similar-product seed', () => {
  it('combines title, category, description and tags', () => {
    const query = buildSimilarQuery({
      title: 'Abaca Market Basket',
      description: 'Handwoven market basket',
      category: { title: 'Home & Living' },
      tags: [{ tag: 'basket' }, { tag: 'abaca' }],
    })

    expect(query).toContain('Abaca Market Basket')
    expect(query).toContain('Home & Living')
    expect(query).toContain('Handwoven market basket')
    expect(query).toContain('abaca')
  })
})
