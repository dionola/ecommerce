import { describe, expect, it, vi } from 'vitest'

import {
  createAgentChatEndpoint,
  splitNdjson,
  translateStrandsEvent,
  type AgentChatDeps,
  type EdgeEnv,
} from '../src/endpoints/agentChatEndpoint'
import { MemoryEdgeLimiter, PostgresEdgeLimiter } from '../src/services/edgeLimiter'

function env(overrides: Partial<EdgeEnv> = {}): EdgeEnv {
  return {
    chatEnabled: true,
    functionName: 'shop-strands-agent',
    turnstileSecret: '',
    dailyBudgetUsd: 1,
    inputUsdPerMillion: 0.1,
    outputUsdPerMillion: 0.5,
    rateIpPerMinute: 20,
    rateSessionPerMinute: 10,
    ...overrides,
  }
}

function fakeReq(body: unknown, headers: Record<string, string> = {}) {
  return {
    json: async () => body,
    headers: new Headers(headers),
    payload: {},
  } as never
}

function deps(overrides: Partial<AgentChatDeps> = {}): AgentChatDeps {
  const e = env()
  return {
    env: e,
    limiter: new MemoryEdgeLimiter(e),
    invokeStrands: async function* () {
      yield `${JSON.stringify({ type: 'citations', citations: [{ title: 'Shipping', url: '/s' }] })}\n`
      yield `${JSON.stringify({ type: 'text_delta', text: 'Hello ' })}\n${JSON.stringify({ type: 'text_delta', text: 'world' })}\n`
      yield `${JSON.stringify({
        type: 'done',
        answer: 'Hello world',
        handoff: false,
        citations: [{ title: 'Shipping', url: '/s' }],
        usage: { input_tokens: 1000, output_tokens: 1000 },
      })}\n`
    },
    loadHistory: async () => [],
    saveTurn: async () => {},
    getCustomerId: async () => null,
    signIdentity: () => null,
    verifyTurnstile: async () => true,
    now: () => 1_700_000_000_000,
    ...overrides,
  }
}

describe('strands edge translation', () => {
  it('maps NDJSON events to the widget SSE dialect', () => {
    expect(translateStrandsEvent({ type: 'text_delta', text: 'hi' })).toEqual({ delta: 'hi' })
    expect(translateStrandsEvent({ type: 'replace', text: 'safe' })).toEqual({ replace: 'safe' })
    expect(
      translateStrandsEvent({ type: 'done', answer: 'A', handoff: true, citations: [] }),
    ).toEqual({
      done: true,
      intent: 'answer',
      confidence: 0,
      citations: [],
      handoff: true,
      answer: 'A',
    })
    expect(translateStrandsEvent({ type: 'mystery' })).toBeNull()
  })

  it('splits NDJSON across chunk boundaries', () => {
    const first = splitNdjson('', '{"type":"text_delta","te')
    expect(first.lines).toEqual([])
    const second = splitNdjson(first.rest, 'xt":"hi"}\n{"type":"done"}\n')
    expect(second.lines).toHaveLength(2)
    expect(second.rest).toBe('')
  })

  it('limiter blocks after the configured rate and budget', async () => {
    const limiter = new MemoryEdgeLimiter(env({ dailyBudgetUsd: 0.001 }))
    expect(await limiter.checkRate('ip', '1.2.3.4', 2, 0)).toBe(false)
    expect(await limiter.checkRate('ip', '1.2.3.4', 2, 0)).toBe(false)
    expect(await limiter.checkRate('ip', '1.2.3.4', 2, 0)).toBe(true)
    await limiter.recordUsage({ input_tokens: 1_000_000, output_tokens: 0 }, new Date(0)) // $0.10 > $0.001 cap
    expect(await limiter.budgetExceeded(new Date(0))).toBe(true)
  })

  it('postgres limiter mirrors the agent abuse SQL', async () => {
    const queries: Array<{ text: string; params?: unknown[] }> = []
    const fakePool = {
      query: async (text: string, params?: unknown[]) => {
        queries.push({ text, params })
        if (text.includes('INSERT INTO agent.rate_limits')) return { rows: [{ count: 3 }] }
        if (text.includes("WHERE key = 'chat_enabled'")) return { rows: [{ value: 'true' }] }
        if (text.includes('SUM(cost_usd_micros)')) return { rows: [{ micros: '2000' }] }
        return { rows: [] }
      },
      end: async () => {},
    }
    const limiter = new PostgresEdgeLimiter({
      connectionString: 'postgresql://unused',
      dailyBudgetUsd: 0.001,
      inputUsdPerMillion: 0.1,
      outputUsdPerMillion: 0.5,
      pool: fakePool as never,
    })
    expect(await limiter.checkRate('ip', '1.2.3.4', 2, 0)).toBe(true) // count 3 > limit 2
    expect(await limiter.budgetExceeded(new Date(0))).toBe(true) // $0.002 >= $0.001
    await limiter.recordUsage({ input_tokens: 1000, output_tokens: 500 }, new Date(0))
    const sql = queries.map((q) => q.text).join('\n')
    expect(sql).toContain('CREATE SCHEMA IF NOT EXISTS agent')
    expect(sql).toContain('agent.rate_limits')
    expect(sql).toContain('cost_usd_micros')
    const insert = queries.find((q) => q.text.includes('INSERT INTO agent.ai_usage_daily'))
    expect(insert?.params).toEqual(['1970-01-01', 1000, 500, 350]) // .0001+.00025 = $0.00035

    const killed = new PostgresEdgeLimiter({
      connectionString: 'postgresql://unused',
      dailyBudgetUsd: 100,
      inputUsdPerMillion: 0.1,
      outputUsdPerMillion: 0.5,
      pool: {
        query: async (text: string) =>
          text.includes("WHERE key = 'chat_enabled'")
            ? { rows: [{ value: 'false' }] }
            : { rows: [] },
        end: async () => {},
      } as never,
    })
    expect(await killed.budgetExceeded(new Date(0))).toBe(true) // kill switch wins over budget
  })
})

describe('agent chat edge endpoint', () => {
  it('streams citations/deltas/done and saves the turn', async () => {
    const saved: unknown[] = []
    const invoked: unknown[] = []
    const d = deps({
      loadHistory: async () => [{ role: 'user' as const, content: 'earlier' }],
      saveTurn: async (args) => {
        saved.push(args)
      },
      invokeStrands: async function* (payload) {
        invoked.push(payload)
        yield `${JSON.stringify({ type: 'text_delta', text: 'Hello world' })}\n`
        yield `${JSON.stringify({ type: 'done', answer: 'Hello world', handoff: false, citations: [] })}\n`
      },
    })
    const handler = createAgentChatEndpoint(d)
    const res = await handler(
      fakeReq({ message: 'hi', session_id: 's1', channel: 'web' }),
    )
    const text = await res.text()
    expect(text).toContain('"delta":"Hello world"')
    expect(text).toContain('"done":true')
    expect(text).toContain('"answer":"Hello world"')
    expect(saved).toHaveLength(1)
    expect(invoked[0]).toMatchObject({
      body: { message: 'hi', channel: 'web', userId: 's1', history: [{ role: 'user', content: 'earlier' }] },
    })
  })

  it('passes only the signed identity header for signed-in shoppers', async () => {
    const invoked: unknown[] = []
    const d = deps({
      getCustomerId: async () => 42,
      signIdentity: (id) => `signed-${id}`,
      invokeStrands: async function* (payload) {
        invoked.push(payload)
        yield `${JSON.stringify({ type: 'done', answer: 'ok', handoff: false, citations: [] })}\n`
      },
    })
    const handler = createAgentChatEndpoint(d)
    await (await handler(fakeReq({ message: 'order?', session_id: 's9' }))).text()
    expect(invoked[0]).toMatchObject({ headers: { 'x-agent-identity': 'signed-42' } })
  })

  it('blocks when the chatbot feature is off', async () => {
    const invoke = vi.fn()
    const d = deps({
      env: env({ chatEnabled: false }),
      invokeStrands: invoke as never,
    })
    const handler = createAgentChatEndpoint(d)
    const res = await handler(fakeReq({ message: 'hi', session_id: 's1' }))
    expect(await res.text()).toContain('resting for today')
    expect(invoke).not.toHaveBeenCalled()
  })

  it('requires Turnstile on a new thread when configured', async () => {
    const e = env({ turnstileSecret: 'secret' })
    const d = deps({ env: e, limiter: new MemoryEdgeLimiter(e), verifyTurnstile: async () => false })
    const handler = createAgentChatEndpoint(d)
    const res = await handler(
      fakeReq({ message: 'hi', session_id: 'new', turnstile_token: 'bad' }),
    )
    expect(await res.text()).toContain('security check')
  })

  it('enforces the daily budget across turns (shared limiter)', async () => {
    const e = env({ dailyBudgetUsd: 0.0001 })
    const d = deps({ env: e, limiter: new MemoryEdgeLimiter(e) })
    const handler = createAgentChatEndpoint(d)
    await (await handler(fakeReq({ message: 'one', session_id: 's1' }))).text()
    const second = await handler(fakeReq({ message: 'two', session_id: 's1' }))
    expect(await second.text()).toContain('resting for today')
  })

  it('answers with the resting error when no Strands function is configured', async () => {
    const e = env({ functionName: '' })
    const handler = createAgentChatEndpoint(
      deps({ env: e, limiter: new MemoryEdgeLimiter(e), invokeStrands: undefined as never }),
    )
    const res = await handler(fakeReq({ message: 'hi', session_id: 's1' }))
    expect(await res.text()).toContain('unavailable')
  })
})
