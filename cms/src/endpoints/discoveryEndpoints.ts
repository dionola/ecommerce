import type { PayloadRequest } from 'payload'

import { similarProducts } from '../search/discovery'
import { parseNaturalLanguageFilters } from '../search/nlFilters'
import { searchProducts } from '../search/search'

function safeLimit(raw: string | null | undefined, max: number, fallback: number): number {
  const value = Number(raw)
  if (!Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(1, Math.trunc(value)))
}

export async function similarProductsEndpoint(req: PayloadRequest): Promise<Response> {
  const slug = String(req.routeParams?.slug ?? '').trim()
  if (!slug) return Response.json({ error: 'Missing product slug' }, { status: 400 })
  const limit = safeLimit(req.searchParams?.get('limit'), 8, 4)
  const docs = await similarProducts(req.payload, slug, limit)
  if (docs === null) return Response.json({ error: 'Product not found' }, { status: 404 })
  return Response.json({ docs, totalDocs: docs.length })
}

export async function naturalLanguageSearchEndpoint(
  req: PayloadRequest,
): Promise<Response> {
  const q = req.searchParams?.get('q')?.trim() ?? ''
  if (!q) return Response.json({ filters: {}, docs: [], totalDocs: 0 })
  const filters = parseNaturalLanguageFilters(q)
  if (!filters.query) {
    return Response.json({ filters, docs: [], totalDocs: 0 })
  }
  const limit = safeLimit(req.searchParams?.get('limit'), 50, 20)
  const result = await searchProducts(req.payload, {
    q: filters.query,
    minPriceCentavos: filters.minPriceCentavos,
    maxPriceCentavos: filters.maxPriceCentavos,
    inStock: filters.inStock,
    sort: filters.sort,
    limit,
  })
  return Response.json({
    filters,
    docs: result.docs.slice(0, limit),
    totalDocs: result.totalDocs,
  })
}
