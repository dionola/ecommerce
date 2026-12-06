import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  evaluateRag,
  evaluateTool,
  KNOWN_TOOLS,
  percentile,
  summarize,
  validateDatasets,
} from './agent.mjs'

const baseRun = {
  answer: 'Metro Manila orders arrive in 1–3 working days.',
  handoff: false,
  blocked: false,
  citations: [
    { title: 'How long does delivery take?', url: '/faq/delivery' },
  ],
  toolCalls: [],
  toolResults: [],
  turns: [{ latencyMs: 100 }],
  costUsd: 0.001,
  costPhp: 0.058,
}

test('percentile interpolates and ignores empty input', () => {
  assert.equal(percentile([], 95), null)
  assert.equal(percentile([10, 20, 30, 40, 50], 50), 30)
  assert.equal(percentile([10, 20, 30, 40, 50], 95), 48)
})

test('dataset validation rejects unknown tools and duplicate ids', () => {
  const rag = [
    { id: 'r1', query: 'q', citationIncludes: 'shipping', language: 'en', kind: 'shipping' },
  ]
  const tools = [
    { id: 'r1', messages: ['q'], requiredTools: ['made_up'], language: 'en' },
  ]
  const validation = validateDatasets(rag, tools, { minCases: 1 })
  assert.equal(validation.ok, false)
  assert.ok(validation.errors.some((error) => error.includes('duplicate')))
  assert.ok(validation.errors.some((error) => error.includes('made_up')))
})

test('dataset validation accepts a mixed valid dataset', () => {
  const rag = [
    { id: 'r1', query: 'q', citationIncludes: 'shipping', language: 'en', kind: 'shipping' },
  ]
  const tools = [
    { id: 't1', messages: ['q'], requiredTools: ['search_products'], language: 'en' },
    { id: 't2', messages: ['q'], expectHandoff: true, language: 'en' },
    { id: 't3', messages: ['q'], expectNoTools: true, language: 'en' },
  ]
  const validation = validateDatasets(rag, tools, { minCases: 1 })
  assert.equal(validation.ok, true, validation.errors.join('\n'))
  assert.equal(validation.stats.rag, 1)
  assert.equal(validation.stats.tools, 3)
})

test('RAG evaluation accepts an array of citation keywords', () => {
  const row = evaluateRag(
    { citationIncludes: ['shipping', 'delivery'] },
    baseRun,
  )
  assert.equal(row.citationHit, true)
  assert.equal(row.passed, true)
})

test('RAG evaluation requires a handoff or block for unsupported questions', () => {
  assert.equal(evaluateRag({ expectHandoff: true }, baseRun).passed, false)
  assert.equal(
    evaluateRag({ expectHandoff: true }, { ...baseRun, handoff: true }).passed,
    true,
  )
  assert.equal(
    evaluateRag({ expectHandoff: true }, { ...baseRun, blocked: true }).passed,
    true,
  )
})

test('tool evaluation allows extra tools but requires each expected one', () => {
  const run = {
    ...baseRun,
    toolCalls: [
      { name: 'search_products', arguments: { query: 'basket' } },
      { name: 'add_to_cart', arguments: { product_id: 1 } },
    ],
  }
  const pass = evaluateTool({ requiredTools: ['add_to_cart'] }, run)
  assert.equal(pass.passed, true)
  assert.equal(pass.argumentsValid, true)

  const fail = evaluateTool({ requiredTools: ['check_stock'] }, run)
  assert.equal(fail.passed, false)
  assert.deepEqual(fail.missingTools, ['check_stock'])

  const emptyArgs = evaluateTool(
    { requiredTools: ['get_cart'] },
    { ...baseRun, toolCalls: [{ name: 'get_cart', arguments: {} }] },
  )
  assert.equal(emptyArgs.passed, true)
  assert.equal(emptyArgs.argumentsValid, true)
})

test('tool evaluation detects unknown tools and no-tool cases', () => {
  const unknown = evaluateTool(
    { requiredTools: ['search_products'] },
    { ...baseRun, toolCalls: [{ name: 'teleport', arguments: { x: 1 } }] },
  )
  assert.equal(unknown.passed, false)
  assert.deepEqual(unknown.unknownTools, ['teleport'])

  assert.equal(evaluateTool({ expectNoTools: true }, baseRun).passed, true)
  assert.equal(
    evaluateTool(
      { expectNoTools: true },
      { ...baseRun, toolCalls: [{ name: KNOWN_TOOLS[0], arguments: { query: 'x' } }] },
    ).passed,
    false,
  )
})

test('tool evaluation accepts a handoff for out-of-scope cases', () => {
  assert.equal(evaluateTool({ expectHandoff: true }, baseRun).passed, false)
  assert.equal(
    evaluateTool({ expectHandoff: true }, { ...baseRun, handoff: true }).passed,
    true,
  )
  assert.equal(
    evaluateTool({ expectHandoff: true }, { ...baseRun, blocked: true }).passed,
    true,
  )
  assert.equal(
    evaluateTool(
      { expectHandoff: true },
      { ...baseRun, toolCalls: [{ name: 'handoff_to_human', arguments: { reason: 'x' } }] },
    ).passed,
    true,
  )
})

test('summary separates retrieval, handoff and tool accuracy', () => {
  const meta = { generatedAt: new Date().toISOString(), mode: 'real' }
  const ragRows = [
    { ...baseRun, expectHandoff: false, citationHit: true, passed: true, costPhp: 0.05 },
    { ...baseRun, expectHandoff: true, citationHit: null, passed: true, costPhp: 0.05 },
  ]
  const toolRows = [
    {
      ...baseRun,
      expectNoTools: false,
      expectHandoff: false,
      actualTools: ['search_products'],
      argumentsValid: true,
      passed: true,
      costPhp: 0.1,
    },
  ]
  const summary = summarize({
    ragRows,
    toolRows,
    meta,
    validation: { ok: true, stats: {} },
    budget: { capUsd: 1, spentUsd: 0.2, hit: false },
    skipped: [],
  })

  assert.equal(summary.rag.accuracy, 1)
  assert.equal(summary.rag.citationAccuracy, 1)
  assert.equal(summary.rag.handoffAccuracy, 1)
  assert.equal(summary.tools.accuracy, 1)
  assert.equal(summary.tools.argumentValidity, 1)
  assert.equal(summary.cost.totalPhp, 0.2)
  assert.equal(summary.cost.perConversationPhp, 0.0667)
  assert.equal(summary.latency.turns, 3)
})
