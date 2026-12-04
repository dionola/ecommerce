import { readFile, mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../..')
const dataset = JSON.parse(await readFile(path.join(here, 'dataset.json'), 'utf8'))
const base = process.env.CMS_URL || 'http://localhost:3000'

async function search(query, mode) {
  const url = new URL('/api/store/search', base)
  url.searchParams.set('q', query)
  url.searchParams.set('limit', '10')
  url.searchParams.set('mode', mode)
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Search failed: ${response.status}`)
  const body = await response.json()
  return body.docs.map((doc) => doc.slug)
}

function evaluate(slugs, expected) {
  const top5 = slugs.slice(0, 5)
  const found = expected.filter((slug) => top5.includes(slug)).length
  const recall = expected.length ? found / expected.length : 0
  const firstIndex = slugs.findIndex((slug) => expected.includes(slug))
  const reciprocalRank = firstIndex >= 0 ? 1 / (firstIndex + 1) : 0
  const top1 = firstIndex === 0 ? 1 : 0
  return { recall, reciprocalRank, top1 }
}

async function runMode(mode) {
  const rows = []
  for (const item of dataset) {
    const slugs = await search(item.query, mode)
    rows.push({ ...item, slugs, ...evaluate(slugs, item.expected) })
  }
  const average = (key) => rows.reduce((sum, row) => sum + row[key], 0) / rows.length
  return {
    mode,
    queries: rows.length,
    recallAt5: Number(average('recall').toFixed(4)),
    mrr: Number(average('reciprocalRank').toFixed(4)),
    top1: Number(average('top1').toFixed(4)),
    rows,
  }
}

const hybrid = await runMode('hybrid')
const fts = await runMode('fts')
const result = {
  generatedAt: new Date().toISOString(),
  dataset: 'evals/search/dataset.json',
  queries: dataset.length,
  hybrid: { recallAt5: hybrid.recallAt5, mrr: hybrid.mrr, top1: hybrid.top1 },
  fts: { recallAt5: fts.recallAt5, mrr: fts.mrr, top1: fts.top1 },
  details: { hybrid: hybrid.rows, fts: fts.rows },
}

const dir = path.join(root, 'evals/results')
await mkdir(dir, { recursive: true })
const stamp = result.generatedAt.replace(/[:.]/g, '-')
await writeFile(path.join(dir, `search-${stamp}.json`), JSON.stringify(result, null, 2))
await writeFile(path.join(dir, 'latest-search.json'), JSON.stringify(result, null, 2))

console.log(`Queries: ${dataset.length}`)
console.table({
  hybrid: result.hybrid,
  fts: result.fts,
})
