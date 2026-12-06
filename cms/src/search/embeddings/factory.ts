import {
  createBedrockEmbeddingProvider,
  type BedrockEmbeddingKind,
  type BedrockEmbeddingOptions,
} from './bedrock'
import { createLocalEmbeddingProvider } from './local'
import { EmbeddingError, type EmbeddingProvider } from './types'

let cached: EmbeddingProvider | null = null

type ProviderOverrides = Partial<Omit<BedrockEmbeddingOptions, 'kind'>>

export function buildEmbeddingProvider(
  kind = process.env.EMBEDDING_PROVIDER || 'local',
  overrides: ProviderOverrides = {},
): EmbeddingProvider {
  const normalized = kind.trim().toLowerCase()
  if (normalized === 'local') return createLocalEmbeddingProvider()
  if (normalized === 'titan' || normalized === 'cohere') {
    return createBedrockEmbeddingProvider({
      kind: normalized as BedrockEmbeddingKind,
      region:
        overrides.region ||
        process.env.EMBEDDING_REGION ||
        process.env.AWS_REGION ||
        'ap-southeast-1',
      ...overrides,
    })
  }
  throw new EmbeddingError(
    `unknown EMBEDDING_PROVIDER: ${kind} (expected local, titan or cohere)`,
    'factory',
  )
}

export function getEmbeddingProvider(): EmbeddingProvider {
  if (!cached) cached = buildEmbeddingProvider()
  return cached
}

export function resetEmbeddingProvider(): void {
  cached = null
}

export async function embedQuery(text: string): Promise<number[]> {
  const provider = getEmbeddingProvider()
  const vectors = await provider.embed([text], 'query')
  const vector = vectors[0]
  if (!vector) {
    throw new EmbeddingError('query embedding was empty', provider.name)
  }
  return vector
}
