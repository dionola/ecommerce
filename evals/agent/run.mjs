import {
  ROOT,
  loadDatasets,
  runSuite,
  validateDatasets,
  writeResult,
} from '../lib/agent.mjs'

function arg(name, fallback = '') {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : fallback
}

const validateOnly = process.argv.includes('--validate-only')
const root = ROOT

if (validateOnly) {
  const { rag, tools } = await loadDatasets(root)
  const validation = validateDatasets(rag, tools)
  console.log(JSON.stringify(validation, null, 2))
  if (!validation.ok) process.exit(1)
  process.exit(0)
}

const base = arg('url', process.env.AGENT_URL || 'http://localhost:8002')
const budgetUsd = Number(arg('budget', process.env.EVAL_BUDGET_USD || 0))
const maxCases = Number(arg('limit', process.env.EVAL_MAX_CASES || 0))
const label = arg('label', process.env.EVAL_LABEL || '')

let result
try {
  result = await runSuite({ base, root, budgetUsd, maxCases, label })
} catch (error) {
  console.error(`eval:agent failed: ${error instanceof Error ? error.message : error}`)
  process.exit(1)
}

const file = await writeResult(result, { prefix: 'agent', root })

const totalCases = result.rag.cases + result.tools.cases
const totalErrors = result.rag.errors + result.tools.errors
if (result.meta.mode === 'real' && totalCases > 0 && totalErrors === totalCases) {
  console.error(
    `every eval case failed (${totalErrors}/${totalCases}); check the agent URL, debug token and rate limits`,
  )
  process.exit(1)
}

console.log(
  JSON.stringify(
    {
      file,
      mode: result.meta.mode,
      label: result.meta.label || null,
      provider: result.meta.provider,
      model: result.meta.model,
      promptVersion: result.meta.promptVersion,
      datasetVersion: result.meta.datasetVersion,
      validation: result.validation.stats,
      rag: result.rag,
      tools: result.tools,
      latency: result.latency,
      cost: result.cost,
      budget: result.budget,
      skipped: result.skipped,
    },
    null,
    2,
  ),
)
