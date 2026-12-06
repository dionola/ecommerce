export type NaturalLanguageFilters = {
  query: string
  minPriceCentavos?: number
  maxPriceCentavos?: number
  inStock?: boolean
  sort?: 'price-asc' | 'price-desc' | 'newest'
}

function toCentavos(raw: string): number | undefined {
  const value = Number(raw.replace(/,/g, '').replace(/k$/i, '000'))
  if (!Number.isFinite(value) || value <= 0) return undefined
  return Math.round(value * 100)
}

/**
 * Deterministic NL pre-filter for phrases such as "under 500", "in stock" and
 * "cheapest". It is intentionally lexical: no model call is required, so the
 * endpoint stays fast and testable. The remaining words go to search.
 */
export function parseNaturalLanguageFilters(input: string): NaturalLanguageFilters {
  let query = input.trim()
  const result: NaturalLanguageFilters = { query }

  const max = query.match(/(?:under|below|less than|max(?:imum)?|hanggang)\s*(?:php|₱)?\s*([\d,]+k?)/i)
  if (max?.[1]) {
    result.maxPriceCentavos = toCentavos(max[1])
    query = query.replace(max[0], ' ')
  }
  const min = query.match(/(?:over|above|more than|min(?:imum)?|from)\s*(?:php|₱)?\s*([\d,]+k?)/i)
  if (min?.[1]) {
    result.minPriceCentavos = toCentavos(min[1])
    query = query.replace(min[0], ' ')
  }
  if (/\b(?:in stock|available|on hand)\b/i.test(query)) {
    result.inStock = true
    query = query.replace(/\b(?:in stock|available|on hand)\b/gi, ' ')
  }
  if (/\b(?:cheapest|lowest price|pinakamura|budget)\b/i.test(query)) {
    result.sort = 'price-asc'
    query = query.replace(/\b(?:cheapest|lowest price|pinakamura|budget)\b/gi, ' ')
  } else if (/\b(?:newest|latest|bago)\b/i.test(query)) {
    result.sort = 'newest'
    query = query.replace(/\b(?:newest|latest|bago)\b/gi, ' ')
  }

  result.query = query.replace(/\s+/g, ' ').trim()
  return result
}
