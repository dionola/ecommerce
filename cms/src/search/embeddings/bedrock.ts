import {
  BedrockRuntimeClient,
  InvokeModelCommand,
} from '@aws-sdk/client-bedrock-runtime'

import { EMBEDDING_DIM } from '../embedding'
import {
  EmbeddingError,
  type EmbeddingInputType,
  type EmbeddingProvider,
} from './types'

export type BedrockEmbeddingKind = 'titan' | 'cohere'
export type BedrockEmbeddingSender = Pick<BedrockRuntimeClient, 'send'>

export type BedrockEmbeddingOptions = {
  kind: BedrockEmbeddingKind
  region: string
  client?: BedrockEmbeddingSender
  modelId?: string
  modelVersion?: string
  maxConcurrency?: number
  batchSize?: number
}

const DEFAULT_MODELS: Record<BedrockEmbeddingKind, string> = {
  titan: 'amazon.titan-embed-text-v2:0',
  cohere: 'cohere.embed-multilingual-v3',
}

const DEFAULT_VERSIONS: Record<BedrockEmbeddingKind, string> = {
  titan: 'titan-embed-text-v2:1024',
  cohere: 'cohere-embed-multilingual-v3:1024',
}

const TITAN_MAX_CONCURRENCY = 4
const COHERE_BATCH_SIZE = 48

function validateVector(
  value: unknown,
  dimensions: number,
  provider: string,
): number[] {
  if (!Array.isArray(value) || value.length !== dimensions) {
    throw new EmbeddingError(
      `expected a ${dimensions}-dimension vector, got ${Array.isArray(value) ? value.length : typeof value}`,
      provider,
    )
  }
  const vector = value.map((item) => Number(item))
  if (vector.some((item) => !Number.isFinite(item))) {
    throw new EmbeddingError('embedding contained a non-finite value', provider)
  }
  return vector
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor
      cursor += 1
      results[index] = await fn(items[index], index)
    }
  })
  await Promise.all(workers)
  return results
}

export function createBedrockEmbeddingProvider(
  options: BedrockEmbeddingOptions,
): EmbeddingProvider {
  const { kind, region } = options
  const dimensions = EMBEDDING_DIM
  const modelId = options.modelId || DEFAULT_MODELS[kind]
  const modelVersion =
    process.env.EMBEDDING_MODEL_VERSION ||
    options.modelVersion ||
    DEFAULT_VERSIONS[kind]
  const providerName = `bedrock-${kind}`
  const client =
    options.client ||
    new BedrockRuntimeClient({ region, maxAttempts: 3 })

  const invoke = async (body: string): Promise<Record<string, unknown>> => {
    try {
      const response = await client.send(
        new InvokeModelCommand({
          modelId,
          contentType: 'application/json',
          accept: 'application/json',
          body: new TextEncoder().encode(body),
        }),
      )
      if (!response.body) {
        throw new EmbeddingError('Bedrock returned an empty body', providerName)
      }
      return JSON.parse(new TextDecoder().decode(response.body)) as Record<string, unknown>
    } catch (error) {
      if (error instanceof EmbeddingError) throw error
      throw new EmbeddingError('Bedrock embedding call failed', providerName, error)
    }
  }

  const embedTitan = async (texts: string[]): Promise<number[][]> => {
    return mapLimit(
      texts,
      options.maxConcurrency ?? TITAN_MAX_CONCURRENCY,
      async (text) => {
        const body = JSON.stringify({
          inputText: text,
          dimensions,
          normalize: true,
        })
        const payload = await invoke(body)
        return validateVector(payload.embedding, dimensions, providerName)
      },
    )
  }

  const embedCohere = async (
    texts: string[],
    inputType: EmbeddingInputType,
  ): Promise<number[][]> => {
    const batches: string[][] = []
    const size = options.batchSize ?? COHERE_BATCH_SIZE
    for (let index = 0; index < texts.length; index += size) {
      batches.push(texts.slice(index, index + size))
    }
    const embedded = await mapLimit(batches, 2, async (batch) => {
      const body = JSON.stringify({
        texts: batch,
        input_type: inputType === 'query' ? 'search_query' : 'search_document',
        truncate: 'END',
        embedding_types: ['float'],
      })
      const payload = await invoke(body)
      if (!Array.isArray(payload.embeddings) || payload.embeddings.length !== batch.length) {
        throw new EmbeddingError(
          'Cohere returned the wrong number of embeddings',
          providerName,
        )
      }
      return payload.embeddings.map((vector) =>
        validateVector(vector, dimensions, providerName),
      )
    })
    return embedded.flat()
  }

  return {
    name: providerName,
    modelVersion,
    dimensions,
    async embed(texts, inputType) {
      if (texts.length === 0) return []
      return kind === 'titan' ? embedTitan(texts) : embedCohere(texts, inputType)
    },
  }
}
