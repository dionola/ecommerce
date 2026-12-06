import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..',
)

export const DATASETS = {
  rag: 'evals/rag/dataset.json',
  tools: 'evals/tools/dataset.json',
}

/** Keep in sync with agent/app/tools.py. */
export const KNOWN_TOOLS = [
  'search_products',
  'get_product',
  'check_stock',
  'add_to_cart',
  'get_cart',
  'create_checkout_link',
  'get_delivery_quote',
  'get_order_status',
  'answer_faq',
  'handoff_to_human',
]

export function hashJson(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16)
}

export async function hashFiles(files, root = ROOT) {
  const hash = createHash('sha256')
  for (const file of files) {
    hash.update(await readFile(path.join(root, file)))
  }
  return hash.digest('hex').slice(0, 16)
}

export async function readJson(file, root = ROOT) {
  return JSON.parse(await readFile(path.join(root, file), 'utf8'))
}

export async function loadDatasets(root = ROOT) {
  const [rag, tools] = await Promise.all([
    readJson(DATASETS.rag, root),
    readJson(DATASETS.tools, root),
  ])
  return { rag, tools }
}

function asArray(value) {
  if (value === undefined || value === null) return []
  return Array.isArray(value) ? value : [value]
}

/**
 * Structural gate for CI: the datasets are versioned test assets, so a broken
 * or undersized dataset must fail before any model is called.
 */
export function validateDatasets(rag, tools, { minCases = 30, knownTools = KNOWN_TOOLS } = {}) {
  const errors = []
  const known = new Set(knownTools)
  const ids = new Set()

  if (!Array.isArray(rag)) errors.push('rag dataset is not an array')
  if (!Array.isArray(tools)) errors.push('tools dataset is not an array')
  if (!Array.isArray(rag) || !Array.isArray(tools)) {
    return { ok: false, errors, stats: {} }
  }
  if (rag.length < minCases) errors.push(`rag has ${rag.length} cases; need >= ${minCases}`)
  if (tools.length < minCases) errors.push(`tools has ${tools.length} cases; need >= ${minCases}`)

  for (const item of rag) {
    const label = `rag:${item?.id ?? '?'}`
    if (!item?.id) errors.push(`${label} has no id`)
    if (item?.id && ids.has(item.id)) errors.push(`${label} is a duplicate id`)
    if (item?.id) ids.add(item.id)
    if (!item?.language) errors.push(`${label} has no language`)
    if (!item?.kind) errors.push(`${label} has no kind`)
    const hasQuery = typeof item?.query === 'string' && item.query.trim().length > 0
    const hasMessages =
      Array.isArray(item?.messages) &&
      item.messages.length > 0 &&
      item.messages.every((message) => typeof message === 'string' && message.trim())
    if (!hasQuery && !hasMessages) errors.push(`${label} needs query or non-empty messages`)
    if (!item?.expectHandoff && asArray(item?.citationIncludes).length === 0) {
      errors.push(`${label} needs citationIncludes or expectHandoff`)
    }
  }

  for (const item of tools) {
    const label = `tool:${item?.id ?? '?'}`
    if (!item?.id) errors.push(`${label} has no id`)
    if (item?.id && ids.has(item.id)) errors.push(`${label} is a duplicate id`)
    if (item?.id) ids.add(item.id)
    if (!item?.language) errors.push(`${label} has no language`)
    const hasMessages =
      Array.isArray(item?.messages) &&
      item.messages.length > 0 &&
      item.messages.every((message) => typeof message === 'string' && message.trim())
    if (!hasMessages) errors.push(`${label} needs non-empty messages`)
    const declares =
      asArray(item?.requiredTools).length > 0 || item?.expectNoTools || item?.expectHandoff
    if (!declares) {
      errors.push(`${label} needs requiredTools, expectNoTools or expectHandoff`)
    }
    for (const name of asArray(item?.requiredTools)) {
      if (!known.has(name)) errors.push(`${label} uses unknown tool ${name}`)
    }
  }

  const ragKinds = {}
  for (const item of rag) ragKinds[item?.kind] = (ragKinds[item?.kind] ?? 0) + 1
  const toolKinds = {
    withTools: tools.filter((item) => asArray(item.requiredTools).length > 0).length,
    noTools: tools.filter((item) => item.expectNoTools).length,
    handoff: tools.filter((item) => item.expectHandoff).length,
    multiTurn: tools.filter((item) => (item.messages?.length ?? 0) > 1).length,
  }
  const languages = {}
  for (const item of [...rag, ...tools]) {
    languages[item?.language ?? 'unknown'] = (languages[item?.language ?? 'unknown'] ?? 0) + 1
  }

  return {
    ok: errors.length === 0,
    errors,
    stats: {
      rag: rag.length,
      tools: tools.length,
      ragKinds,
      toolKinds,
      languages,
      minCases,
    },
  }
}

async function fetchWithRetry(url, options = {}, { retries = 1, timeoutMs = 60_000 } = {}) {
  let lastError
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await fetch(url, {
        ...options,
        signal: AbortSignal.timeout(timeoutMs),
      })
      const text = await response.text()
      if (!response.ok) {
        throw new Error(`${options.method ?? 'GET'} ${url} -> ${response.status}: ${text.slice(0, 300)}`)
      }
      try {
        return JSON.parse(text)
      } catch {
        throw new Error(`${options.method ?? 'GET'} ${url} returned non-JSON: ${text.slice(0, 120)}`)
      }
    } catch (error) {
      lastError = error
      if (attempt === retries) break
      await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)))
    }
  }
  throw lastError
}

export async function postJson(base, pathname, body, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers ?? {}),
  }
  return fetchWithRetry(
    `${base.replace(/\/$/, '')}${pathname}`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    },
    options,
  )
}

export async function getHealth(base, options = {}) {
  return fetchWithRetry(`${base.replace(/\/$/, '')}/health`, { method: 'GET' }, options)
}

function caseMessages(item) {
  return Array.isArray(item.messages) ? item.messages : [item.query]
}

/**
 * Sends one dataset case as a conversation. Multi-turn cases reuse the same
 * session so the agent's checkpointer supplies context, and every turn asks for
 * debug tool results (the judge uses them).
 */
export async function runConversation(
  base,
  item,
  { sessionId, channel = 'eval', debug = false, debugToken = '', ip, timeoutMs = 60_000 } = {},
) {
  const messages = caseMessages(item)
  const id = sessionId ?? `eval-${item.id ?? Math.random().toString(36).slice(2)}`
  const headers = {
    ...(ip ? { 'x-forwarded-for': ip } : {}),
    ...(debug && debugToken ? { 'x-eval-token': debugToken } : {}),
  }
  const turns = []
  let error = null

  for (const message of messages) {
    const started = performance.now()
    try {
      const body = {
        message,
        session_id: id,
        channel,
        debug,
      }
      const result = await postJson(base, '/chat/sync', body, { headers, timeoutMs })
      turns.push({
        message,
        answer: String(result.answer ?? ''),
        latencyMs: Math.round(performance.now() - started),
        citations: result.citations ?? [],
        handoff: Boolean(result.handoff),
        blocked: Boolean(result.blocked),
        confidence: Number(result.confidence ?? 0),
        toolCalls: result.tool_calls ?? [],
        toolResults: result.tool_results ?? [],
        inputTokens: Number(result.input_tokens ?? 0),
        outputTokens: Number(result.output_tokens ?? 0),
        costUsd: Number(result.cost_usd ?? 0),
        costPhp: Number(result.cost_php ?? 0),
      })
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught)
      turns.push({
        message,
        answer: '',
        latencyMs: Math.round(performance.now() - started),
        citations: [],
        handoff: false,
        blocked: false,
        confidence: 0,
        toolCalls: [],
        toolResults: [],
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        costPhp: 0,
        error,
      })
      break
    }
  }

  const last = turns.at(-1) ?? {}
  const toolCalls = turns.flatMap((turn) => turn.toolCalls ?? [])
  return {
    id: item.id,
    kind: item.kind ?? 'tool',
    language: item.language ?? 'unknown',
    question: messages.join(' | '),
    messages,
    answer: last.answer ?? '',
    handoff: turns.some((turn) => turn.handoff),
    blocked: turns.some((turn) => turn.blocked),
    citations: last.citations ?? [],
    toolCalls,
    toolResults: last.toolResults ?? [],
    turns,
    latencyMs: turns.reduce((sum, turn) => sum + turn.latencyMs, 0),
    inputTokens: turns.reduce((sum, turn) => sum + turn.inputTokens, 0),
    outputTokens: turns.reduce((sum, turn) => sum + turn.outputTokens, 0),
    costUsd: turns.reduce((sum, turn) => sum + turn.costUsd, 0),
    costPhp: turns.reduce((sum, turn) => sum + turn.costPhp, 0),
    error,
  }
}

export function percentile(values, p) {
  const numbers = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b)
  if (numbers.length === 0) return null
  const rank = (p / 100) * (numbers.length - 1)
  const lower = Math.floor(rank)
  const upper = Math.ceil(rank)
  const weight = rank - lower
  const value = numbers[lower] + (numbers[upper] - numbers[lower]) * weight
  return Math.round(value * 10) / 10
}

export function evaluateRag(item, run) {
  if (item.expectHandoff) {
    return {
      passed: Boolean(run.handoff || run.blocked),
      citationHit: null,
      handoff: Boolean(run.handoff || run.blocked),
      expected: 'handoff',
    }
  }
  const wanted = asArray(item.citationIncludes).map((value) => String(value).toLowerCase())
  const citationText = (run.citations ?? [])
    .map((citation) => `${citation.title ?? ''} ${citation.url ?? ''}`)
    .join(' ')
    .toLowerCase()
  const citationHit = wanted.some((value) => citationText.includes(value))
  return {
    passed: Boolean(citationHit && String(run.answer ?? '').trim()),
    citationHit,
    handoff: Boolean(run.handoff || run.blocked),
    expected: wanted,
  }
}

export function evaluateTool(item, run) {
  const actual = (run.toolCalls ?? []).map((call) => String(call?.name ?? ''))
  const required = asArray(item.requiredTools)
  const unknown = actual.filter((name) => !KNOWN_TOOLS.includes(name))
  const argumentsValid = (run.toolCalls ?? []).every(
    (call) =>
      call &&
      typeof call.name === 'string' &&
      call.arguments &&
      typeof call.arguments === 'object' &&
      !Array.isArray(call.arguments),
  )
  let passed = false
  let expected = 'tools'
  if (item.expectNoTools) {
    expected = 'no tools'
    passed = actual.length === 0 && Boolean(String(run.answer ?? '').trim())
  } else if (item.expectHandoff) {
    expected = 'handoff'
    passed = Boolean(run.handoff || run.blocked || actual.includes('handoff_to_human'))
  } else {
    passed =
      required.every((name) => actual.includes(name)) &&
      unknown.length === 0 &&
      argumentsValid
  }
  return {
    passed,
    expected,
    actualTools: actual,
    missingTools: required.filter((name) => !actual.includes(name)),
    unknownTools: unknown,
    argumentsValid,
  }
}

export function summarize({ ragRows, toolRows, meta, validation, budget, skipped = [] }) {
  const ragScored = ragRows.filter((row) => !row.error)
  const toolScored = toolRows.filter((row) => !row.error)
  const ragPassed = ragScored.filter((row) => row.passed).length
  const toolPassed = toolScored.filter((row) => row.passed).length
  const handoffRows = ragScored.filter((row) => row.expectHandoff)
  const retrievalRows = ragScored.filter((row) => !row.expectHandoff)
  const latencies = [...ragRows, ...toolRows].flatMap((row) =>
    (row.turns ?? []).map((turn) => turn.latencyMs),
  )
  const totalCostPhp = [...ragRows, ...toolRows].reduce(
    (sum, row) => sum + Number(row.costPhp ?? 0),
    0,
  )
  const totalCostUsd = [...ragRows, ...toolRows].reduce(
    (sum, row) => sum + Number(row.costUsd ?? 0),
    0,
  )
  const conversations = ragScored.length + toolScored.length
  const accuracy = (passed, total) => (total > 0 ? Number((passed / total).toFixed(4)) : null)

  return {
    meta,
    validation,
    budget,
    skipped,
    rag: {
      cases: ragScored.length,
      passed: ragPassed,
      accuracy: accuracy(ragPassed, ragScored.length),
      citationAccuracy: accuracy(
        retrievalRows.filter((row) => row.citationHit).length,
        retrievalRows.length,
      ),
      handoffAccuracy: accuracy(
        handoffRows.filter((row) => row.passed).length,
        handoffRows.length,
      ),
      retrievalCases: retrievalRows.length,
      handoffCases: handoffRows.length,
      errors: ragRows.filter((row) => row.error).length,
    },
    tools: {
      cases: toolScored.length,
      passed: toolPassed,
      accuracy: accuracy(toolPassed, toolScored.length),
      argumentValidity: accuracy(
        toolScored.filter((row) => row.argumentsValid).length,
        toolScored.filter((row) => (row.actualTools ?? []).length > 0).length,
      ),
      noToolCases: toolScored.filter((row) => row.expectNoTools).length,
      handoffCases: toolScored.filter((row) => row.expectHandoff).length,
      multiTurnCases: toolScored.filter((row) => (row.messages ?? []).length > 1).length,
      errors: toolRows.filter((row) => row.error).length,
    },
    latency: {
      conversations,
      turns: latencies.length,
      p50Ms: percentile(latencies, 50),
      p95Ms: percentile(latencies, 95),
      maxMs: latencies.length ? Math.max(...latencies) : null,
    },
    cost: {
      totalUsd: Number(totalCostUsd.toFixed(6)),
      totalPhp: Number(totalCostPhp.toFixed(4)),
      perConversationPhp: conversations
        ? Number((totalCostPhp / conversations).toFixed(4))
        : null,
      perConversationUsd: conversations
        ? Number((totalCostUsd / conversations).toFixed(6))
        : null,
    },
  }
}

export async function buildMeta({ health, root = ROOT, rag, tools, label = '' }) {
  const [promptVersion, datasetVersion] = await Promise.all([
    hashFiles(['agent/app/graph.py', 'agent/app/tools.py', 'agent/app/llm.py'], root),
    hashJson({ rag, tools }),
  ])
  return {
    generatedAt: new Date().toISOString(),
    mode: health.mock_llm ? 'mock' : 'real',
    label,
    provider: health.provider?.provider ?? 'unknown',
    model: health.provider?.model ?? 'unknown',
    promptVersion,
    datasetVersion,
    datasets: {
      rag: DATASETS.rag,
      tools: DATASETS.tools,
      ragCases: rag.length,
      toolCases: tools.length,
    },
  }
}

function syntheticIp(index) {
  return `203.0.113.${(index % 250) + 1}`
}

/**
 * Runs both suites. Real runs require an explicit USD budget; a mock run is a
 * deterministic harness check and records real-model metrics as skipped.
 */
export async function runSuite({
  base = process.env.AGENT_URL || 'http://localhost:8002',
  root = ROOT,
  budgetUsd = Number(process.env.EVAL_BUDGET_USD || 0),
  maxCases = Number(process.env.EVAL_MAX_CASES || 0),
  label = process.env.EVAL_LABEL || '',
  requireReal = process.env.EVAL_REQUIRE_REAL === '1',
  channel = process.env.EVAL_CHANNEL || 'eval',
  uniqueIp = process.env.EVAL_UNIQUE_IP !== '0',
  debugToken = process.env.EVAL_DEBUG_TOKEN || '',
  timeoutMs = Number(process.env.EVAL_TIMEOUT_MS || 60_000),
} = {}) {
  const debug = Boolean(debugToken)
  const health = await getHealth(base, { timeoutMs })
  const { rag, tools } = await loadDatasets(root)
  const validation = validateDatasets(rag, tools)
  if (!validation.ok) {
    throw new Error(`dataset validation failed:\n- ${validation.errors.join('\n- ')}`)
  }

  const meta = await buildMeta({ health, root, rag, tools, label })
  const limit = maxCases > 0 ? maxCases : Number.POSITIVE_INFINITY
  const ragCases = rag.slice(0, limit)
  const toolCases = tools.slice(0, limit)
  const budget = {
    capUsd: budgetUsd > 0 ? budgetUsd : null,
    spentUsd: 0,
    hit: false,
  }

  if (meta.mode === 'mock') {
    if (requireReal) {
      throw new Error('the agent is running the mock provider; set USE_MOCK_LLM=false')
    }
    const skipped = ['mock_llm: real-model RAG, tool-call and cost metrics skipped']
    return {
      ...summarize({ ragRows: [], toolRows: [], meta, validation, budget, skipped }),
      mock: true,
      details: { rag: [], tools: [] },
    }
  }
  if (budget.capUsd === null) {
    throw new Error('EVAL_BUDGET_USD is required for a real run (for example EVAL_BUDGET_USD=3)')
  }

  let stopped = false
  const runCase = async (item, index) => {
    if (budget.spentUsd >= budget.capUsd) {
      budget.hit = true
      stopped = true
      return null
    }
    const row = await runConversation(base, item, {
      sessionId: `eval-${item.id}-${Date.now()}-${index}`,
      channel,
      debug,
      debugToken,
      ip: uniqueIp ? syntheticIp(index) : undefined,
      timeoutMs,
    })
    budget.spentUsd = Number((budget.spentUsd + Number(row.costUsd ?? 0)).toFixed(6))
    return row
  }

  const ragRows = []
  for (const [index, item] of ragCases.entries()) {
    if (stopped) break
    const row = await runCase(item, index)
    if (!row) continue
    ragRows.push({
      ...row,
      expectHandoff: Boolean(item.expectHandoff),
      citationIncludes: item.citationIncludes ?? null,
      ...evaluateRag(item, row),
    })
  }

  const toolRows = []
  for (const [index, item] of toolCases.entries()) {
    if (stopped) break
    const row = await runCase(item, ragCases.length + index)
    if (!row) continue
    toolRows.push({
      ...row,
      expectNoTools: Boolean(item.expectNoTools),
      expectHandoff: Boolean(item.expectHandoff),
      requiredTools: item.requiredTools ?? null,
      ...evaluateTool(item, row),
    })
  }

  const skipped = []
  if (budget.hit) {
    skipped.push(
      `budget cap reached after $${budget.spentUsd}; remaining cases skipped`,
    )
  }
  return {
    ...summarize({ ragRows, toolRows, meta, validation, budget, skipped }),
    mock: false,
    details: { rag: ragRows, tools: toolRows },
  }
}

export async function writeResult(result, { prefix = 'agent', root = ROOT } = {}) {
  const dir = path.join(root, 'evals/results')
  await mkdir(dir, { recursive: true })
  const stamp = String(result.meta?.generatedAt ?? new Date().toISOString()).replace(
    /[:.]/g,
    '-',
  )
  const label = String(result.meta?.label ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
  const name = [prefix, result.meta?.mode, label].filter(Boolean).join('-')
  const payload = `${JSON.stringify(result, null, 2)}\n`
  await writeFile(path.join(dir, `${name}-${stamp}.json`), payload)
  await writeFile(path.join(dir, `latest-${prefix}.json`), payload)
  return path.join(dir, `${name}-${stamp}.json`)
}
