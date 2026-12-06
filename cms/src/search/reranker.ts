import {
  BedrockRuntimeClient,
  InvokeModelCommand,
} from '@aws-sdk/client-bedrock-runtime'

export type RerankResult = {
  index: number
  score: number
}

export interface Reranker {
  name: string
  rerank(query: string, documents: string[]): Promise<RerankResult[]>
}

export type BedrockRerankSender = Pick<BedrockRuntimeClient, 'send'>

export class RerankError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message)
    this.name = 'RerankError'
    this.cause = cause
  }
}

export class BedrockCohereReranker implements Reranker {
  readonly name = 'bedrock-cohere-rerank-3.5'
  private readonly client: BedrockRerankSender
  private readonly modelId: string
  private readonly topN: number

  constructor(options: {
    region: string
    client?: BedrockRerankSender
    modelId?: string
    topN?: number
  }) {
    this.client =
      options.client || new BedrockRuntimeClient({ region: options.region, maxAttempts: 3 })
    this.modelId = options.modelId || 'cohere.rerank-v3-5:0'
    this.topN = options.topN || 20
  }

  async rerank(query: string, documents: string[]): Promise<RerankResult[]> {
    if (documents.length === 0) return []
    try {
      const response = await this.client.send(
        new InvokeModelCommand({
          modelId: this.modelId,
          contentType: 'application/json',
          accept: 'application/json',
          body: new TextEncoder().encode(
            JSON.stringify({
              query,
              documents,
              top_n: Math.min(this.topN, documents.length),
              api_version: 2,
            }),
          ),
        }),
      )
      if (!response.body) throw new RerankError('Bedrock returned an empty rerank body')
      const payload = JSON.parse(new TextDecoder().decode(response.body)) as {
        results?: Array<{ index?: number; relevance_score?: number }>
      }
      if (!Array.isArray(payload.results)) {
        throw new RerankError('Bedrock rerank response had no results')
      }
      return payload.results
        .map((result) => ({
          index: Number(result.index),
          score: Number(result.relevance_score),
        }))
        .filter(
          (result) =>
            Number.isInteger(result.index) &&
            result.index >= 0 &&
            result.index < documents.length &&
            Number.isFinite(result.score),
        )
        .sort((left, right) => right.score - left.score)
    } catch (error) {
      if (error instanceof RerankError) throw error
      throw new RerankError('Bedrock rerank call failed', error)
    }
  }
}

let cached: Reranker | null = null

export function getReranker(): Reranker | null {
  if (process.env.RERANKER_ENABLED !== 'true') return null
  if (cached) return cached
  const provider = (process.env.RERANKER_PROVIDER || 'bedrock').toLowerCase()
  if (provider !== 'bedrock') {
    throw new RerankError(`unsupported RERANKER_PROVIDER: ${provider}`)
  }
  const topN = Number(process.env.RERANKER_TOP_N || 20)
  cached = new BedrockCohereReranker({
    region: process.env.RERANKER_REGION || process.env.AWS_REGION || 'ap-southeast-1',
    modelId: process.env.RERANKER_MODEL_ID || 'cohere.rerank-v3-5:0',
    topN: Number.isFinite(topN) && topN > 0 ? topN : 20,
  })
  return cached
}

export function resetReranker(): void {
  cached = null
}
