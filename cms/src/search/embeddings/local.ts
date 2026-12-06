import { EMBEDDING_DIM, embedText } from '../embedding'
import type { EmbeddingInputType, EmbeddingProvider } from './types'

export const LOCAL_MODEL_VERSION = 'local-hash-v1:1024'

export function createLocalEmbeddingProvider(): EmbeddingProvider {
  return {
    name: 'local',
    modelVersion: process.env.EMBEDDING_MODEL_VERSION || LOCAL_MODEL_VERSION,
    dimensions: EMBEDDING_DIM,
    async embed(texts: string[], _inputType: EmbeddingInputType): Promise<number[][]> {
      return texts.map(embedText)
    },
  }
}
