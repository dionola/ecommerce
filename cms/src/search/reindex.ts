import 'dotenv/config'
import { getPayload } from 'payload'

import config from '../payload.config'
import { getEmbeddingProvider } from './embeddings/factory'
import { indexSource, type SourceType } from './indexer'

const payload = await getPayload({ config })
const provider = getEmbeddingProvider()
console.log(
  `Embedding provider: ${provider.name} (${provider.modelVersion}, ${provider.dimensions}d)`,
)
const sources: Array<[SourceType, string]> = [
  ['product', 'products'],
  ['faq', 'faqs'],
  ['policy', 'policies'],
  ['page', 'pages'],
]

let total = 0
for (const [type, collection] of sources) {
  const docs = (await payload.find({
    collection: collection as never,
    limit: 1000,
    depth: 0,
    overrideAccess: true,
  })) as unknown as { docs: Array<{ id: number }> }
  for (const doc of docs.docs) {
    total += await indexSource(payload, type, Number(doc.id))
  }
  console.log(`${type}: ${docs.docs.length} document(s)`)
}
console.log(`Indexed ${total} chunk(s)`)
process.exit(0)
