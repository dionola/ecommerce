export type EmbeddingInputType = 'document' | 'query'

export interface EmbeddingProvider {
  name: string
  modelVersion: string
  dimensions: number
  embed(texts: string[], inputType: EmbeddingInputType): Promise<number[][]>
}

export class EmbeddingError extends Error {
  readonly provider: string

  constructor(message: string, provider: string, cause?: unknown) {
    super(message)
    this.name = 'EmbeddingError'
    this.provider = provider
    this.cause = cause
  }
}
