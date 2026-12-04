import type { Payload } from 'payload'

import { searchPool } from './db'
import {
  chunkText,
  contentHash,
  embedText,
  MODEL_VERSION,
  richTextToPlain,
} from './embedding'

export type SourceType = 'product' | 'faq' | 'policy' | 'page'

type Chunk = {
  title: string
  url: string
  text: string
  metadata: Record<string, unknown>
}

type ProductDoc = {
  id: number
  title?: string
  slug?: string
  description?: string
  tags?: Array<{ tag?: string }>
  brand?: { name?: string } | number
  category?: { title?: string } | number
  priceCentavos?: number
  inStock?: boolean
}

type TextDoc = {
  id: number
  title?: string
  slug?: string
  question?: string
  answer?: unknown
  content?: unknown
  summary?: string
  category?: string
}

function productChunks(product: ProductDoc): Chunk[] {
  const brand = typeof product.brand === 'object' ? product.brand?.name : undefined
  const category = typeof product.category === 'object' ? product.category?.title : undefined
  const tags = (product.tags ?? []).map((tag) => tag.tag).filter(Boolean).join(' ')
  const text = [
    product.title,
    product.description,
    category,
    brand,
    tags,
    'handmade',
    'filipino',
    'philippines',
  ]
    .filter(Boolean)
    .join('. ')
  return chunkText(text).map((chunk, index) => ({
    title: product.title ?? 'Product',
    url: `/product/${product.slug ?? product.id}`,
    text: chunk,
    metadata: {
      sourceType: 'product',
      sourceId: product.id,
      title: product.title,
      slug: product.slug,
      category,
      brand,
      priceCentavos: product.priceCentavos,
      inStock: product.inStock,
      chunkIndex: index,
    },
  }))
}

function contentChunks(type: SourceType, doc: TextDoc): Chunk[] {
  const body =
    type === 'faq'
      ? `${doc.question ?? ''}\n${richTextToPlain(doc.answer)}`
      : `${doc.title ?? ''}\n${doc.summary ?? ''}\n${richTextToPlain(doc.content)}`
  const url =
    type === 'faq' ? `/support#faq` : `/${doc.slug ?? String(doc.id)}`
  return chunkText(body).map((chunk, index) => ({
    title: doc.title ?? doc.question ?? 'Tindahan',
    url,
    text: chunk,
    metadata: {
      sourceType: type,
      sourceId: doc.id,
      title: doc.title ?? doc.question,
      slug: doc.slug,
      category: doc.category,
      chunkIndex: index,
    },
  }))
}

async function loadChunks(
  payload: Payload,
  sourceType: SourceType,
  sourceId: number,
): Promise<Chunk[]> {
  if (sourceType === 'product') {
    const product = (await payload.findByID({
      collection: 'products',
      id: sourceId,
      depth: 1,
      overrideAccess: true,
    })) as unknown as ProductDoc | null
    return product ? productChunks(product) : []
  }
  const collection =
    sourceType === 'faq' ? 'faqs' : sourceType === 'policy' ? 'policies' : 'pages'
  const doc = (await payload.findByID({
    collection,
    id: sourceId,
    depth: 0,
    overrideAccess: true,
  })) as unknown as TextDoc | null
  return doc ? contentChunks(sourceType, doc) : []
}

export async function deleteChunks(sourceType: string, sourceId: number): Promise<void> {
  await searchPool().query(
    'DELETE FROM search.content_chunks WHERE source_type = $1 AND source_id = $2',
    [sourceType, sourceId],
  )
}

export async function indexSource(
  payload: Payload,
  sourceType: SourceType,
  sourceId: number,
): Promise<number> {
  const chunks = await loadChunks(payload, sourceType, sourceId)
  await deleteChunks(sourceType, sourceId)
  if (chunks.length === 0) return 0

  const pool = searchPool()
  for (const chunk of chunks) {
    const hash = contentHash(`${MODEL_VERSION}:${chunk.text}`)
    await pool.query(
      `INSERT INTO search.content_chunks
        (source_type, source_id, chunk_index, title, url, text, metadata, embedding, model_version, content_hash, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::vector,$9,$10,now())`,
      [
        sourceType,
        sourceId,
        chunk.metadata.chunkIndex ?? 0,
        chunk.title,
        chunk.url,
        chunk.text,
        JSON.stringify(chunk.metadata),
        `[${embedText(chunk.text).join(',')}]`,
        MODEL_VERSION,
        hash,
      ],
    )
  }
  return chunks.length
}

export async function enqueueEmbedding(
  payload: Payload,
  sourceType: SourceType,
  sourceId: number,
  action: 'index' | 'delete',
): Promise<void> {
  await payload.create({
    collection: 'embedding-jobs',
    data: { sourceType, sourceId, action, status: 'pending' } as never,
    overrideAccess: true,
  })
}

export async function processEmbeddingJobs(payload: Payload, limit = 20): Promise<number> {
  const jobs = await payload.find({
    collection: 'embedding-jobs',
    where: { status: { equals: 'pending' } },
    limit,
    sort: 'createdAt',
    depth: 0,
    overrideAccess: true,
  })
  let processed = 0
  for (const job of jobs.docs) {
    const doc = job as unknown as {
      id: number
      sourceType: SourceType
      sourceId: number
      action: 'index' | 'delete'
      attempts?: number
    }
    await payload.update({
      collection: 'embedding-jobs',
      id: doc.id,
      data: { status: 'processing' } as never,
      overrideAccess: true,
    })
    try {
      if (doc.action === 'delete') await deleteChunks(doc.sourceType, doc.sourceId)
      else await indexSource(payload, doc.sourceType, doc.sourceId)
      await payload.update({
        collection: 'embedding-jobs',
        id: doc.id,
        data: { status: 'done', attempts: (doc.attempts ?? 0) + 1 } as never,
        overrideAccess: true,
      })
      processed += 1
    } catch (error) {
      await payload.update({
        collection: 'embedding-jobs',
        id: doc.id,
        data: {
          status: 'failed',
          attempts: (doc.attempts ?? 0) + 1,
          error: error instanceof Error ? error.message : 'index failed',
        } as never,
        overrideAccess: true,
      })
    }
  }
  return processed
}
