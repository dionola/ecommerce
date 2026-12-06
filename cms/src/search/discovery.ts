import type { Payload } from 'payload'

import { searchProducts } from './search'

type ProductLike = {
  title?: string | null
  description?: string | null
  slug?: string | null
  category?: { title?: string | null; slug?: string | null } | string | number | null
  tags?: Array<{ tag?: string | null }> | null
}

/** Builds the lexical seed for similar products from title, category and tags. */
export function buildSimilarQuery(product: ProductLike): string {
  const category =
    product.category && typeof product.category === 'object'
      ? String(product.category.title ?? product.category.slug ?? '')
      : ''
  const tags = Array.isArray(product.tags)
    ? product.tags.map((tag) => tag.tag ?? '').filter(Boolean)
    : []
  return [product.title, category, product.description, ...tags]
    .filter(Boolean)
    .join(' ')
    .slice(0, 500)
}

export async function similarProducts(
  payload: Payload,
  slug: string,
  limit = 4,
): Promise<Array<Record<string, unknown>> | null> {
  const found = await payload.find({
    collection: 'products',
    where: { slug: { equals: slug } },
    limit: 1,
    depth: 2,
    overrideAccess: true,
  })
  const product = found.docs[0] as unknown as ProductLike | undefined
  if (!product) return null
  const query = buildSimilarQuery(product)
  if (!query) return []
  const result = await searchProducts(payload, {
    q: query,
    limit: Math.min(20, limit + 4),
    inStock: true,
  })
  const seen = new Set<string>()
  return result.docs
    .filter((doc) => {
      const item = doc as { slug?: string; title?: string; id?: string | number }
      const key = String(item.title ?? item.slug ?? item.id ?? '').toLowerCase()
      if (!key || item.slug === slug || seen.has(key)) return false
      seen.add(key)
      return true
    })
    .slice(0, limit) as Array<Record<string, unknown>>
}
