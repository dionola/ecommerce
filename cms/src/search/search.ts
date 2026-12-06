import type { Payload } from 'payload'

import { searchPool } from './db'
import { tokens } from './embedding'
import { embedQuery, getEmbeddingProvider } from './embeddings/factory'
import { getReranker } from './reranker'

const SYNONYMS: Record<string, string[]> = {
  baso: ['mug', 'cup'],
  plato: ['plate', 'bowl'],
  regalo: ['gift', 'present'],
  pangregalo: ['gift', 'present'],
  mura: ['sulit', 'affordable', 'budget'],
  sulit: ['value', 'affordable'],
  matibay: ['matibay', 'durable', 'quality'],
  malambot: ['soft'],
  basket: ['basket', 'bayong'],
  bayong: ['bayong', 'basket'],
  ilaw: ['lamp', 'light'],
  kandila: ['candle'],
  upuan: ['stool', 'chair'],
  telang: ['linen', 'blanket'],
  kumot: ['blanket', 'throw'],
  pinggan: ['plate', 'bowl'],
  kutsara: ['utensil'],
  kutson: ['mat'],
  sampaguita: ['sampaguita', 'candle'],
  hikaw: ['earrings'],
  gift: ['regalo', 'present'],
  kape: ['mug', 'cup'],
  tasa: ['mug', 'cup'],
  mesa: ['table', 'placemat'],
  dekorasyon: ['decor', 'home'],
  probinsya: ['provincial', 'province'],
  araw: ['days'],
  tagal: ['days', 'long'],
  kobre: ['duvet', 'cover'],
  kama: ['bed', 'duvet'],
  mantel: ['tablecloth'],
  salamin: ['mirror'],
  kwadro: ['frame'],
  plorera: ['vase'],
  twalya: ['towel'],
  punda: ['pillowcase'],
}

// Common misspellings and transpositions seen in storefront queries.
const SIGNAL_STOPWORDS = new Set([
  'not',
  'product',
  'products',
  'item',
  'items',
  'thing',
  'things',
  'something',
  'anything',
  'please',
  'want',
  'need',
  'looking',
])

const TYPO_CORRECTIONS: Record<string, string[]> = {
  vace: ['vase'],
  vaes: ['vase'],
  lmap: ['lamp'],
  lampp: ['lamp'],
  mugg: ['mug'],
  towell: ['towel'],
  blankett: ['blanket'],
  pilllow: ['pillow'],
  curtian: ['curtain'],
}

export function normalizeQuery(query: string): string {
  const base = tokens(query)
  const expanded = base.flatMap((token) => [
    token,
    ...(TYPO_CORRECTIONS[token] ?? []),
    ...(SYNONYMS[token] ?? []),
  ])
  return [...new Set(expanded)].join(' ')
}

function ftsQuery(normalized: string): string {
  return tokens(normalized)
    .map((token) => `${token}:*`)
    .join(' | ')
}

type Ranked = { source_id: number; rank: number }

async function ftsResults(normalized: string, modelVersion: string): Promise<Ranked[]> {
  if (!normalized) return []
  const result = await searchPool().query<Ranked>(
    `SELECT source_id,
            row_number() OVER (
              ORDER BY ts_rank_cd(
                to_tsvector('simple', coalesce(title, '') || ' ' || text),
                to_tsquery('simple', $1)
              ) DESC
            )::int AS rank
       FROM search.content_chunks
      WHERE source_type = 'product'
        AND model_version = $2
        AND to_tsvector('simple', coalesce(title, '') || ' ' || text) @@ to_tsquery('simple', $1)
      LIMIT 50`,
    [ftsQuery(normalized), modelVersion],
  )
  return result.rows
}

async function trigramResults(normalized: string, modelVersion: string): Promise<Ranked[]> {
  if (!normalized) return []
  const result = await searchPool().query<Ranked>(
    `SELECT source_id,
            row_number() OVER (ORDER BY similarity(coalesce(title, ''), $1) DESC)::int AS rank
       FROM search.content_chunks
      WHERE source_type = 'product'
        AND model_version = $2
        AND similarity(coalesce(title, ''), $1) > 0.1
      LIMIT 50`,
    [normalized, modelVersion],
  )
  return result.rows
}

async function vectorResults(vector: number[], modelVersion: string): Promise<Ranked[]> {
  if (vector.length === 0) return []
  const result = await searchPool().query<Ranked>(
    `SELECT source_id, row_number() OVER (ORDER BY embedding <=> $1::vector)::int AS rank
       FROM search.content_chunks
      WHERE source_type = 'product'
        AND model_version = $2
        AND embedding IS NOT NULL
        AND 1 - (embedding <=> $1::vector) > 0.1
      LIMIT 50`,
    [`[${vector.join(',')}]`, modelVersion],
  )
  return result.rows
}

export function fuse(lists: Ranked[][], k = 60): Map<number, number> {
  const scores = new Map<number, number>()
  for (const list of lists) {
    for (const entry of list) {
      scores.set(entry.source_id, (scores.get(entry.source_id) ?? 0) + 1 / (k + entry.rank))
    }
  }
  return scores
}

export type RagHit = {
  sourceType: string
  sourceId: number
  title: string
  url: string
  text: string
  score: number
}

type RagRow = {
  source_type: string
  source_id: number
  title: string
  url: string
  text: string
  score: number
}

async function ragVector(
  vector: number[],
  modelVersion: string,
  limit: number,
): Promise<RagRow[]> {
  const result = await searchPool().query<RagRow>(
    `SELECT source_type, source_id, title, url, text,
            1 - (embedding <=> $1::vector) AS score
       FROM search.content_chunks
      WHERE source_type IN ('faq', 'policy', 'page')
        AND model_version = $2
        AND embedding IS NOT NULL
      ORDER BY embedding <=> $1::vector
      LIMIT $3`,
    [`[${vector.join(',')}]`, modelVersion, limit],
  )
  return result.rows
}

async function ragFts(
  normalized: string,
  modelVersion: string,
  limit: number,
): Promise<RagRow[]> {
  const result = await searchPool().query<RagRow>(
    `SELECT source_type, source_id, title, url, text,
            ts_rank_cd(
              to_tsvector('simple', coalesce(title, '') || ' ' || text),
              to_tsquery('simple', $1)
            ) AS score
       FROM search.content_chunks
      WHERE source_type IN ('faq', 'policy', 'page')
        AND model_version = $2
        AND to_tsvector('simple', coalesce(title, '') || ' ' || text) @@ to_tsquery('simple', $1)
      ORDER BY score DESC
      LIMIT $3`,
    [ftsQuery(normalized), modelVersion, limit],
  )
  return result.rows
}

export async function ragSearch(query: string, topK = 4): Promise<RagHit[]> {
  const normalized = normalizeQuery(query)
  if (!normalized) return []
  const provider = getEmbeddingProvider()
  let vector: number[] | null = null
  try {
    vector = await embedQuery(normalized)
  } catch (error) {
    console.warn('[search] RAG query embedding failed; falling back to FTS', error)
  }

  let rows = vector
    ? await ragVector(vector, provider.modelVersion, Math.max(topK, 20))
    : []
  if (rows.length === 0) {
    rows = await ragFts(normalized, provider.modelVersion, Math.max(topK, 20))
  }
  return rows.slice(0, topK).map((row) => ({
    sourceType: row.source_type,
    sourceId: row.source_id,
    title: row.title,
    url: row.url,
    text: row.text,
    score: Math.min(1, Math.max(0, Number(row.score))),
  }))
}

export type SearchParams = {
  q: string
  category?: string
  minPriceCentavos?: number
  maxPriceCentavos?: number
  inStock?: boolean
  page?: number
  limit?: number
  mode?: 'hybrid' | 'fts'
  sort?: 'newest' | 'price-asc' | 'price-desc' | 'name'
}

type SearchDoc = {
  id: string | number
  title?: string | null
  description?: string | null
  priceCentavos?: number | null
}

type RankedEntry = {
  doc: SearchDoc
  signal: boolean
  wordHits: number
  titleHits: number
  exact: number
  score: number
}

function sortRanked(ranked: RankedEntry[], sort: SearchParams['sort']): void {
  if (sort === 'price-asc' || sort === 'price-desc') {
    const direction = sort === 'price-asc' ? 1 : -1
    ranked.sort(
      (left, right) =>
        direction *
        (Number(left.doc.priceCentavos ?? 0) - Number(right.doc.priceCentavos ?? 0)),
    )
    return
  }
  if (sort === 'name') {
    ranked.sort((left, right) =>
      String(left.doc.title ?? '').localeCompare(String(right.doc.title ?? '')),
    )
    return
  }
  ranked.sort(
    (left, right) =>
      right.exact - left.exact ||
      right.wordHits - left.wordHits ||
      right.titleHits - left.titleHits ||
      right.score - left.score,
  )
}

async function maybeRerank(
  query: string,
  entries: RankedEntry[],
  sort?: SearchParams['sort'],
): Promise<RankedEntry[]> {
  if (entries.length < 2 || (sort && sort !== 'newest')) return entries
  let reranker
  try {
    reranker = getReranker()
  } catch (error) {
    console.warn('[search] reranker configuration failed; keeping RRF order', error)
    return entries
  }
  if (!reranker) return entries
  const top = entries.slice(0, 20)
  try {
    const results = await reranker.rerank(
      query,
      top.map((entry) => `${entry.doc.title ?? ''} ${entry.doc.description ?? ''}`),
    )
    const scores = new Map(results.map((result) => [result.index, result.score]))
    const reranked = top
      .map((entry, index) => ({ entry, score: scores.get(index) ?? 0 }))
      .sort((left, right) => right.score - left.score)
      .map((item) => item.entry)
    return [...reranked, ...entries.slice(20)]
  } catch (error) {
    console.warn('[search] reranker failed; keeping RRF order', error)
    return entries
  }
}

export async function searchProducts(payload: Payload, params: SearchParams) {
  const normalized = normalizeQuery(params.q)
  const provider = getEmbeddingProvider()
  let queryVector: number[] | null = null
  if (params.mode !== 'fts') {
    try {
      queryVector = await embedQuery(params.q)
    } catch (error) {
      console.warn('[search] query embedding failed; using lexical search only', error)
    }
  }
  const [fts, trigram, vector] = await Promise.all([
    ftsResults(normalized, provider.modelVersion),
    trigramResults(normalized, provider.modelVersion),
    queryVector ? vectorResults(queryVector, provider.modelVersion) : Promise.resolve([]),
  ])
  const lists = params.mode === 'fts' ? [fts] : [fts, trigram, vector]
  const scores = fuse(lists)
  if (params.mode !== 'fts') {
    const counts = new Map<number, number>()
    for (const list of lists) {
      for (const entry of list) {
        counts.set(entry.source_id, (counts.get(entry.source_id) ?? 0) + 1)
      }
    }
    for (const id of [...scores.keys()]) {
      if ((counts.get(id) ?? 0) < 2) scores.delete(id)
    }
    if (scores.size === 0) {
      const fallback = [trigram, vector, fts].find((list) => list.length > 0) ?? []
      for (const entry of fallback) scores.set(entry.source_id, 1 / (60 + entry.rank))
    }
  }
  const ids = [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 100)
    .map(([id]) => id)
  if (ids.length === 0) return { docs: [], totalDocs: 0 }

  const where: Record<string, unknown> = {
    id: { in: ids },
    status: { equals: 'published' },
  }
  if (params.category) where['category.slug'] = { equals: params.category }
  if (params.minPriceCentavos !== undefined) {
    where.priceCentavos = { greater_than_equal: params.minPriceCentavos }
  }
  if (params.maxPriceCentavos !== undefined) {
    where.priceCentavos = {
      ...(where.priceCentavos as object),
      less_than_equal: params.maxPriceCentavos,
    }
  }
  if (params.inStock) where.inStock = { equals: true }

  const result = await payload.find({
    collection: 'products',
    where: where as never,
    limit: 100,
    depth: 2,
    overrideAccess: true,
  })
  const queryTokens = tokens(normalized)
  const signalTokens = queryTokens.filter((token) => !SIGNAL_STOPWORDS.has(token))
  const ranked = [...result.docs]
    .map((doc) => {
      const title = String((doc as { title?: string }).title ?? '').toLowerCase()
      const text = `${title} ${String((doc as { description?: string }).description ?? '').toLowerCase()}`
      const textWords = text.split(/[^a-z0-9ñ]+/).filter(Boolean)
      const titleWords = new Set(title.split(/[^a-z0-9ñ]+/).filter(Boolean))
      const wordHits = queryTokens.filter((token) => titleWords.has(token)).length
      const hits = queryTokens.filter((token) => title.includes(token)).length
      const signal = signalTokens.some(
        (token) =>
          text.includes(token) ||
          textWords.some(
            (word) =>
              word.length >= 4 &&
              token.length >= 4 &&
              (word.startsWith(token) || token.startsWith(word)),
          ),
      )
      const exact = normalized && title.includes(normalized) ? 1 : 0
      return {
        doc,
        signal,
        // A whole-word title hit is stronger than a partial one: "lamp" should
        // prefer "Metal Table Lamp" over "Linen Lampshade".
        wordHits,
        titleHits: hits,
        exact,
        score:
          (scores.get(Number(doc.id)) ?? 0) +
          wordHits * 0.1 +
          (hits - wordHits) * 0.02 +
          exact * 0.1,
      }
    })
    // Structural search can return low-similarity noise for nonsense queries.
    // Keep only candidates with at least one real query token in the title or
    // description.
    .filter((entry) => entry.signal)
  sortRanked(ranked as RankedEntry[], params.sort)
  const ordered = await maybeRerank(params.q, ranked as RankedEntry[], params.sort)
  const docs = ordered.map((entry) => entry.doc)
  return { docs, totalDocs: docs.length }
}
