import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../..')
const dataset = JSON.parse(
  await readFile(path.join(root, 'evals/search/dataset.json'), 'utf8'),
)
const base = process.env.CMS_URL || 'http://localhost:3000'
const provider = process.env.EMBEDDING_PROVIDER || 'local'
const modelVersion =
  process.env.EMBEDDING_MODEL_VERSION ||
  (provider === 'titan'
    ? 'titan-embed-text-v2:1024'
    : provider === 'cohere'
      ? 'cohere-embed-multilingual-v3:1024'
      : 'local-hash-v1:1024')

function matches(title, expected) {
  const expectedTitles = Array.isArray(expected) ? expected : [expected]
  return expectedTitles.some((item) => title.includes(item.toLowerCase()))
}

async function search(query) {
  const url = new URL('/api/store/search', base)
  url.searchParams.set('q', query)
  url.searchParams.set('limit', '10')
  url.searchParams.set('mode', 'hybrid')
  const response = await fetch(url)
  if (!response.ok) throw new Error(`search failed: ${response.status}`)
  const body = await response.json()
  return body.docs.map((doc) => String(doc.title ?? '').toLowerCase())
}

const rows = []
for (const item of dataset) {
  const results = await search(item.query)
  const first = results.findIndex((title) => matches(title, item.expectedTitle))
  const hitAt5 = results.slice(0, 5).some((title) => matches(title, item.expectedTitle))
  rows.push({
    query: item.query,
    expectedTitle: item.expectedTitle,
    hitAt5: hitAt5 ? 1 : 0,
    reciprocalRank: first >= 0 ? 1 / (first + 1) : 0,
    top1: first === 0 ? 1 : 0,
  })
}

const average = (key) =>
  Number((rows.reduce((sum, row) => sum + row[key], 0) / rows.length).toFixed(4))
const result = {
  generatedAt: new Date().toISOString(),
  provider,
  modelVersion,
  dataset: 'evals/search/dataset.json',
  queries: rows.length,
  recallAt5: average('hitAt5'),
  mrr: average('reciprocalRank'),
  top1: average('top1'),
  misses: rows.filter((row) => row.hitAt5 === 0).map((row) => row.query),
  rows,
}

const dir = path.join(root, 'evals/results')
await mkdir(dir, { recursive: true })
const stamp = result.generatedAt.replace(/[:.]/g, '-')
await writeFile(
  path.join(dir, `embeddings-${provider}-${stamp}.json`),
  `${JSON.stringify(result, null, 2)}\n`,
)
await writeFile(
  path.join(dir, 'latest-embeddings.json'),
  `${JSON.stringify(result, null, 2)}\n`,
)
console.log({
  provider: result.provider,
  modelVersion: result.modelVersion,
  queries: result.queries,
  recallAt5: result.recallAt5,
  mrr: result.mrr,
  top1: result.top1,
})
if (result.misses.length) console.log(`Misses: ${result.misses.join(', ')}`)
