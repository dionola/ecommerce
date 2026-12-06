import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { ROOT, runSuite } from '../lib/agent.mjs'

function fail(message) {
  console.error(`eval:cross-provider failed: ${message}`)
  process.exit(1)
}

async function loadAgents() {
  if (process.env.AGENTS) {
    try {
      return JSON.parse(process.env.AGENTS)
    } catch (error) {
      fail(`AGENTS is not valid JSON: ${error.message}`)
    }
  }
  if (process.env.AGENTS_FILE) {
    const file = path.isAbsolute(process.env.AGENTS_FILE)
      ? process.env.AGENTS_FILE
      : path.join(ROOT, process.env.AGENTS_FILE)
    return JSON.parse(await readFile(file, 'utf8'))
  }
  fail(
    'set AGENTS (JSON array) or AGENTS_FILE. Example: ' +
      `'[{"label":"bedrock-haiku","url":"http://localhost:8002"}]'`,
  )
}

const agents = await loadAgents()
if (!Array.isArray(agents) || agents.length === 0) fail('AGENTS must be a non-empty array')
for (const agent of agents) {
  if (!agent.label || !agent.url) fail('every agent needs label and url')
}

const budgetUsd = Number(process.env.EVAL_BUDGET_USD || 3)
const maxCases = Number(process.env.EVAL_MAX_CASES || 0)
const requireReal = process.env.EVAL_ALLOW_MOCK !== '1'
const remaining = { value: budgetUsd }
const results = []

for (const agent of agents) {
  if (remaining.value <= 0) {
    results.push({
      label: agent.label,
      url: agent.url,
      skipped: 'shared budget exhausted before this agent ran',
    })
    continue
  }
  try {
    const result = await runSuite({
      base: agent.url,
      root: ROOT,
      budgetUsd: remaining.value,
      maxCases,
      label: agent.label,
      requireReal,
    })
    remaining.value = Number((remaining.value - result.budget.spentUsd).toFixed(6))
    results.push({
      label: agent.label,
      url: agent.url,
      meta: {
        ...result.meta,
        model: agent.model || result.meta.model,
        provider: agent.provider || result.meta.provider,
      },
      rag: result.rag,
      tools: result.tools,
      latency: result.latency,
      cost: result.cost,
      budget: result.budget,
      skipped: result.skipped,
    })
  } catch (error) {
    results.push({
      label: agent.label,
      url: agent.url,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

const generatedAt = new Date().toISOString()
const payload = {
  generatedAt,
  kind: 'cross-provider',
  budget: {
    capUsd: budgetUsd,
    spentUsd: Number((budgetUsd - remaining.value).toFixed(6)),
    remainingUsd: Number(remaining.value.toFixed(6)),
  },
  agents: results.map((result) => {
    if (result.error) return result
    return {
      label: result.label,
      url: result.url,
      provider: result.meta.provider,
      model: result.meta.model,
      mode: result.meta.mode,
      promptVersion: result.meta.promptVersion,
      datasetVersion: result.meta.datasetVersion,
      rag: result.rag,
      tools: result.tools,
      latency: result.latency,
      cost: result.cost,
      budget: result.budget,
      skipped: result.skipped,
    }
  }),
}

const dir = path.join(ROOT, 'evals/results')
await mkdir(dir, { recursive: true })
const stamp = generatedAt.replace(/[:.]/g, '-')
const text = `${JSON.stringify(payload, null, 2)}\n`
await writeFile(path.join(dir, `cross-provider-${stamp}.json`), text)
await writeFile(path.join(dir, 'latest-cross-provider.json'), text)

const table = payload.agents.map((agent) => ({
  agent: agent.label,
  provider: agent.provider ?? '—',
  model: agent.model ?? '—',
  mode: agent.mode ?? '—',
  rag: agent.rag?.accuracy ?? '—',
  citations: agent.rag?.citationAccuracy ?? '—',
  tools: agent.tools?.accuracy ?? '—',
  p95ms: agent.latency?.p95Ms ?? '—',
  phpPerChat: agent.cost?.perConversationPhp ?? '—',
  note: agent.error ?? agent.skipped?.join?.('; ') ?? '',
}))
console.log(
  JSON.stringify(
    {
      file: path.join(dir, `cross-provider-${stamp}.json`),
      budget: payload.budget,
      agents: payload.agents.length,
    },
    null,
    2,
  ),
)
console.table(table)
const allFailed = payload.agents.some((agent) => {
  if (!agent.rag || !agent.tools) return false
  const cases = agent.rag.cases + agent.tools.cases
  const errors = agent.rag.errors + agent.tools.errors
  return cases > 0 && errors === cases
})
if (payload.agents.some((agent) => agent.error) || allFailed) process.exit(1)
