import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  createBedrockEmbeddingProvider,
  type BedrockEmbeddingSender,
} from '../src/search/embeddings/bedrock'
import {
  buildEmbeddingProvider,
  embedQuery,
  getEmbeddingProvider,
  resetEmbeddingProvider,
} from '../src/search/embeddings/factory'
import { EmbeddingError } from '../src/search/embeddings/types'
import {
  BedrockCohereReranker,
  getReranker,
  RerankError,
  resetReranker,
  type BedrockRerankSender,
} from '../src/search/reranker'

class FakeSender {
  calls: Array<{ modelId: string; body: Record<string, unknown> }> = []

  constructor(
    private readonly handler: (body: Record<string, unknown>) => Record<string, unknown>,
  ) {}

  async send(command: {
    input: { modelId?: string; body?: Uint8Array }
  }): Promise<{ body: Uint8Array }> {
    const raw = command.input.body ?? new Uint8Array()
    const body = JSON.parse(new TextDecoder().decode(raw)) as Record<string, unknown>
    this.calls.push({ modelId: command.input.modelId ?? '', body })
    return {
      body: new TextEncoder().encode(JSON.stringify(this.handler(body))),
    }
  }
}

function vector(value: number): number[] {
  return Array.from({ length: 1024 }, () => value)
}

afterEach(() => {
  vi.unstubAllEnvs()
  resetEmbeddingProvider()
  resetReranker()
})

describe('local embeddings', () => {
  it('is deterministic and 1024-dimensional', async () => {
    const provider = buildEmbeddingProvider('local')

    const [first] = await provider.embed(['basket'], 'document')
    const [second] = await provider.embed(['basket'], 'query')

    expect(provider.name).toBe('local')
    expect(provider.modelVersion).toBe('local-hash-v1:1024')
    expect(first).toHaveLength(1024)
    expect(second).toEqual(first)
  })

  it('returns no vectors for an empty batch', async () => {
    const provider = buildEmbeddingProvider('local')
    expect(await provider.embed([], 'document')).toEqual([])
  })
})

describe('Bedrock embeddings', () => {
  it('calls Titan with dimensions and normalization', async () => {
    const sender = new FakeSender(() => ({
      embedding: vector(0.25),
      inputTextTokenCount: 3,
    }))
    const provider = createBedrockEmbeddingProvider({
      kind: 'titan',
      region: 'us-east-1',
      client: sender as unknown as BedrockEmbeddingSender,
      modelVersion: 'titan-test:1024',
    })

    const [result] = await provider.embed(['hello'], 'document')

    expect(provider.name).toBe('bedrock-titan')
    expect(provider.modelVersion).toBe('titan-test:1024')
    expect(result).toHaveLength(1024)
    expect(sender.calls[0]?.modelId).toBe('amazon.titan-embed-text-v2:0')
    expect(sender.calls[0]?.body).toEqual({
      inputText: 'hello',
      dimensions: 1024,
      normalize: true,
    })
  })

  it('preserves order for a multi-text Titan batch', async () => {
    const sender = new FakeSender((body) => ({
      embedding: vector(Number(String(body.inputText).length)),
    }))
    const provider = createBedrockEmbeddingProvider({
      kind: 'titan',
      region: 'us-east-1',
      client: sender as unknown as BedrockEmbeddingSender,
    })

    const result = await provider.embed(['a', 'bb', 'ccc'], 'document')

    expect(result.map((item) => item[0])).toEqual([1, 2, 3])
  })

  it('calls Cohere with search_document and search_query', async () => {
    const sender = new FakeSender((body) => ({
      embeddings: (body.texts as string[]).map(() => vector(0.5)),
    }))
    const provider = createBedrockEmbeddingProvider({
      kind: 'cohere',
      region: 'us-east-1',
      client: sender as unknown as BedrockEmbeddingSender,
    })

    await provider.embed(['one', 'two'], 'document')
    await provider.embed(['query'], 'query')

    expect(sender.calls[0]?.modelId).toBe('cohere.embed-multilingual-v3')
    expect(sender.calls[0]?.body.input_type).toBe('search_document')
    expect(sender.calls[1]?.body.input_type).toBe('search_query')
  })

  it('batches Cohere requests', async () => {
    const sender = new FakeSender((body) => ({
      embeddings: (body.texts as string[]).map(() => vector(0.1)),
    }))
    const provider = createBedrockEmbeddingProvider({
      kind: 'cohere',
      region: 'us-east-1',
      client: sender as unknown as BedrockEmbeddingSender,
      batchSize: 2,
    })

    const result = await provider.embed(['a', 'b', 'c'], 'document')

    expect(result).toHaveLength(3)
    expect(sender.calls).toHaveLength(2)
  })

  it('rejects a vector with the wrong dimension', async () => {
    const sender = new FakeSender(() => ({ embedding: [0.1, 0.2] }))
    const provider = createBedrockEmbeddingProvider({
      kind: 'titan',
      region: 'us-east-1',
      client: sender as unknown as BedrockEmbeddingSender,
    })

    await expect(provider.embed(['hello'], 'document')).rejects.toBeInstanceOf(EmbeddingError)
  })

  it('wraps provider failures', async () => {
    const sender = {
      async send() {
        throw new Error('boom')
      },
    }
    const provider = createBedrockEmbeddingProvider({
      kind: 'titan',
      region: 'us-east-1',
      client: sender as unknown as BedrockEmbeddingSender,
    })

    await expect(provider.embed(['hello'], 'document')).rejects.toBeInstanceOf(EmbeddingError)
  })
})

describe('embedding factory', () => {
  it('builds a Titan provider with region and model', () => {
    const provider = buildEmbeddingProvider('titan', {
      region: 'ap-southeast-1',
      modelVersion: 'custom-v1',
    })

    expect(provider.name).toBe('bedrock-titan')
    expect(provider.modelVersion).toBe('custom-v1')
  })

  it('rejects an unknown provider', () => {
    expect(() => buildEmbeddingProvider('mystery')).toThrow(EmbeddingError)
  })

  it('caches until reset', () => {
    const first = getEmbeddingProvider()
    const second = getEmbeddingProvider()
    resetEmbeddingProvider()
    const third = getEmbeddingProvider()

    expect(first).toBe(second)
    expect(third).not.toBe(first)
  })

  it('embeds a query through the active provider', async () => {
    vi.stubEnv('EMBEDDING_PROVIDER', 'local')
    resetEmbeddingProvider()

    const vector = await embedQuery('basket')

    expect(vector).toHaveLength(1024)
  })
})

describe('Bedrock reranker', () => {
  it('sorts results and sends the Cohere v2 body', async () => {
    const sender = new FakeSender(() => ({
      results: [
        { index: 0, relevance_score: 0.2 },
        { index: 1, relevance_score: 0.9 },
      ],
    }))
    const reranker = new BedrockCohereReranker({
      region: 'us-east-1',
      client: sender as unknown as BedrockRerankSender,
      topN: 2,
    })

    const results = await reranker.rerank('basket', ['first', 'second'])

    expect(results).toEqual([
      { index: 1, score: 0.9 },
      { index: 0, score: 0.2 },
    ])
    expect(sender.calls[0]?.body).toEqual({
      query: 'basket',
      documents: ['first', 'second'],
      top_n: 2,
      api_version: 2,
    })
  })

  it('returns no results for an empty document list', async () => {
    const sender = new FakeSender(() => ({ results: [] }))
    const reranker = new BedrockCohereReranker({
      region: 'us-east-1',
      client: sender as unknown as BedrockRerankSender,
    })

    expect(await reranker.rerank('basket', [])).toEqual([])
    expect(sender.calls).toHaveLength(0)
  })

  it('wraps failures', async () => {
    const sender = {
      async send() {
        throw new Error('boom')
      },
    }
    const reranker = new BedrockCohereReranker({
      region: 'us-east-1',
      client: sender as unknown as BedrockRerankSender,
    })

    await expect(reranker.rerank('basket', ['one'])).rejects.toBeInstanceOf(RerankError)
  })

  it('is disabled unless the flag is true', () => {
    vi.stubEnv('RERANKER_ENABLED', 'false')
    resetReranker()
    expect(getReranker()).toBeNull()

    vi.stubEnv('RERANKER_ENABLED', 'true')
    vi.stubEnv('RERANKER_REGION', 'us-east-1')
    resetReranker()
    expect(getReranker()?.name).toBe('bedrock-cohere-rerank-3.5')
  })
})
