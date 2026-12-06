import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../..')
const agent = process.env.AGENT_URL || 'http://localhost:8002'

async function post(pathname, body) {
  const response = await fetch(`${agent}${pathname}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!response.ok) throw new Error(`${pathname} failed: ${response.status}`)
  return response.json()
}

const rag = JSON.parse(await readFile(path.join(root, 'evals/rag/dataset.json'), 'utf8'))
const tools = JSON.parse(await readFile(path.join(root, 'evals/tools/dataset.json'), 'utf8'))
const health = await fetch(`${agent}/health`).then((response) => response.json())
const mock = Boolean(health.mock_llm)

const ragRows = []
if (!mock) {
  for (const item of rag) {
    const result = await post('/chat/sync', { message: item.query, session_id: `rag-${item.query}` })
    const citation = result.citations?.[0]?.title ?? ''
    const citationHit = citation.toLowerCase().includes(item.citationIncludes.toLowerCase())
    const grounded = Boolean(result.answer) && Boolean(citation) && result.confidence >= 0.15
    ragRows.push({ ...item, citation, confidence: result.confidence, citationHit, grounded })
  }
}

const toolRows = []
for (const item of tools) {
  const result = await post('/route', { message: item.query, session_id: 'tools' })
  toolRows.push({ ...item, predicted: result.intent, correct: result.intent === item.intent })
}

const result = {
  generatedAt: new Date().toISOString(),
  mock,
  rag: mock
    ? {
        cases: 0,
        citationAccuracy: null,
        groundedness: null,
        skipped: 'mock_llm: real-model RAG eval is Phase 7',
      }
    : {
        cases: ragRows.length,
        citationAccuracy: ragRows.filter((row) => row.citationHit).length / ragRows.length,
        groundedness: ragRows.filter((row) => row.grounded).length / ragRows.length,
      },
  tools: {
    cases: toolRows.length,
    accuracy: toolRows.filter((row) => row.correct).length / toolRows.length,
  },
  details: { rag: ragRows, tools: toolRows },
}

const dir = path.join(root, 'evals/results')
await mkdir(dir, { recursive: true })
const stamp = result.generatedAt.replace(/[:.]/g, '-')
await writeFile(path.join(dir, `agent-${stamp}.json`), JSON.stringify(result, null, 2))
await writeFile(path.join(dir, 'latest-agent.json'), JSON.stringify(result, null, 2))
console.table({ rag: result.rag, tools: result.tools })
