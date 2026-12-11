import { InvokeWithResponseStreamCommand, LambdaClient } from '@aws-sdk/client-lambda'
import type { PayloadRequest } from 'payload'

import { signAgentIdentity } from '../lib/agentIdentity'
import {
  createEdgeLimiter,
  MemoryEdgeLimiter,
  type EdgeLimiterLike,
  type TokenUsage,
} from '../services/edgeLimiter'
import { currentCustomerId } from './cartHelpers'

export { MemoryEdgeLimiter, type TokenUsage }

/**
 * AWS-profile chat edge.
 *
 * The storefront widget normally streams from the LangGraph agent
 * directly (Startup Stack / self-hosted). On AWS there is no public
 * agent HTTP service: the Strands Lambda is IAM-invoked, so the CMS —
 * which already owns the shopper session, Turnstile, and conversations —
 * fronts it. This endpoint:
 *
 *   1. applies the same entry guards as agent/app/main.py
 *      (kill switch via CHAT_ENABLED, per-IP/session rate limits,
 *      daily budget from reported token usage, Turnstile on new threads)
 *   2. loads conversation history from Payload `conversations`
 *   3. invokes the Strands Lambda with response streaming and translates
 *      its NDJSON events into the widget's SSE dialect
 *      ({delta} / {citations} / {done, intent, confidence, handoff, answer})
 *   4. persists the turn back to the same conversation
 *
 * Rate/budget counters use the shared Postgres limiter
 * (cms/src/services/edgeLimiter.ts, same `agent` schema as the Python
 * abuse store) when DATABASE_URL is set, in-memory otherwise. Set
 * STRANDS_AGENT_FUNCTION_NAME to enable; without it the endpoint
 * answers with the resting error frame.
 */

export type ChatTurn = { role: 'user' | 'assistant'; content: string }
export type StrandsInvokePayload = {
  headers: Record<string, string>
  body: {
    message: string
    channel: string
    userId: string
    history: ChatTurn[]
  }
}
export type EdgeEnv = {
  chatEnabled: boolean
  functionName: string
  turnstileSecret: string
  dailyBudgetUsd: number
  inputUsdPerMillion: number
  outputUsdPerMillion: number
  rateIpPerMinute: number
  rateSessionPerMinute: number
}

export function edgeEnvFromProcess(env: NodeJS.ProcessEnv = process.env): EdgeEnv {
  return {
    chatEnabled: env.CHAT_ENABLED !== 'false',
    functionName: env.STRANDS_AGENT_FUNCTION_NAME ?? '',
    turnstileSecret: env.TURNSTILE_SECRET ?? '',
    dailyBudgetUsd: Number(env.DAILY_AI_BUDGET_USD ?? 1),
    inputUsdPerMillion: Number(env.LLM_INPUT_USD_PER_MILLION ?? 0.1),
    outputUsdPerMillion: Number(env.LLM_OUTPUT_USD_PER_MILLION ?? 0.5),
    rateIpPerMinute: Number(env.RATE_LIMIT_IP_PER_MINUTE ?? 20),
    rateSessionPerMinute: Number(env.RATE_LIMIT_SESSION_PER_MINUTE ?? 10),
  }
}

export function splitNdjson(buffer: string, chunk: string): { lines: string[]; rest: string } {
  const parts = `${buffer}${chunk}`.split('\n')
  const rest = parts.pop() ?? ''
  return { lines: parts.filter((line) => line.trim()), rest }
}

export function translateStrandsEvent(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object') return null
  const event = raw as Record<string, unknown>
  if (event.type === 'text_delta') return { delta: String(event.text ?? '') }
  if (event.type === 'citations') return { citations: event.citations ?? [] }
  if (event.type === 'replace') return { replace: String(event.text ?? '') }
  if (event.type === 'done') {
    return {
      done: true,
      intent: 'answer',
      confidence: event.handoff ? 0 : 1,
      citations: event.citations ?? [],
      handoff: Boolean(event.handoff),
      answer: String(event.answer ?? ''),
    }
  }
  return null
}

export type AgentChatDeps = {
  env: EdgeEnv
  limiter: EdgeLimiterLike
  invokeStrands: (
    payload: StrandsInvokePayload,
  ) => AsyncIterable<string> | Promise<AsyncIterable<string>>
  loadHistory: (req: PayloadRequest, userId: string) => Promise<ChatTurn[]>
  saveTurn: (args: {
    req: PayloadRequest
    userId: string
    userText: string
    answer: string
    handoff: boolean
    customerId: number | null
  }) => Promise<void>
  getCustomerId: (req: PayloadRequest) => Promise<number | null>
  signIdentity: (customerId: number) => string | null
  verifyTurnstile: (token: string | null, ip: string) => Promise<boolean>
  now?: () => number
}

let lambdaClient: LambdaClient | null = null

async function defaultInvokeStrands(
  env: EdgeEnv,
  payload: StrandsInvokePayload,
): Promise<AsyncIterable<string>> {
  lambdaClient ??= new LambdaClient({ region: process.env.AWS_REGION })
  const response = await lambdaClient.send(
    new InvokeWithResponseStreamCommand({
      FunctionName: env.functionName,
      Payload: new TextEncoder().encode(JSON.stringify(payload)),
    }),
  )
  const stream = response.EventStream
  if (!stream) throw new Error('Strands invoke returned no stream')
  const eventStream = stream
  const decoder = new TextDecoder()
  async function* iterate(): AsyncGenerator<string> {
    for await (const event of eventStream) {
      const chunk = (event as { PayloadChunk?: { Payload?: Uint8Array } }).PayloadChunk?.Payload
      if (chunk) yield decoder.decode(chunk, { stream: true })
      const complete = (event as { InvokeComplete?: { ErrorCode?: string } }).InvokeComplete
      if (complete?.ErrorCode) throw new Error(`Strands invoke failed (${complete.ErrorCode})`)
    }
  }
  return iterate()
}

async function verifyTurnstileDefault(token: string | null, ip: string): Promise<boolean> {
  const secret = process.env.TURNSTILE_SECRET ?? ''
  if (!secret) return true
  if (!token) return false
  const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ secret, response: token, remoteip: ip }),
  })
  const body = (await response.json()) as { success?: boolean }
  return body.success === true
}

type ConversationDoc = {
  id: number
  messages?: Array<{ direction?: string; text?: string }>
}

async function findConversation(req: PayloadRequest, userId: string) {
  const found = await req.payload.find({
    collection: 'conversations',
    where: { channel: { equals: 'web' }, externalUserId: { equals: userId } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  return found.docs[0] as unknown as ConversationDoc | undefined
}

async function loadHistoryDefault(req: PayloadRequest, userId: string): Promise<ChatTurn[]> {
  const conversation = await findConversation(req, userId)
  const turns = (conversation?.messages ?? [])
    .filter((m) => m && typeof m.text === 'string')
    .map((m) => ({
      role: (m.direction === 'outbound' ? 'assistant' : 'user') as ChatTurn['role'],
      content: m.text as string,
    }))
  return turns.slice(-10)
}

async function saveTurnDefault(args: {
  req: PayloadRequest
  userId: string
  userText: string
  answer: string
  handoff: boolean
  customerId: number | null
}): Promise<void> {
  const { req, userId, userText, answer, handoff, customerId } = args
  const existing = await findConversation(req, userId)
  const now = new Date().toISOString()
  const messages = [
    ...(existing?.messages ?? []).map((m) => ({
      direction: m.direction === 'outbound' ? 'outbound' : 'inbound',
      text: String(m.text ?? ''),
    })),
    { direction: 'inbound', text: userText, at: now, actor: 'customer' },
    { direction: 'outbound', text: answer, at: now, actor: 'agent' },
  ]
  const data = {
    channel: 'web',
    externalUserId: userId,
    displayName: userId,
    status: handoff ? 'handoff' : 'open',
    messages,
    lastMessageAt: now,
    ...(customerId ? { customer: customerId } : {}),
  }
  if (existing) {
    await req.payload.update({
      collection: 'conversations',
      id: existing.id,
      data: data as never,
      overrideAccess: true,
    })
  } else {
    await req.payload.create({
      collection: 'conversations',
      data: data as never,
      overrideAccess: true,
    })
  }
}

function sseFrame(payload: Record<string, unknown>): string {
  return `data: ${JSON.stringify(payload)}\n\n`
}

type ParsedChatBody = {
  message: string
  sessionId: string
  channel: string
  turnstileToken: string | null
}

async function parseChatBody(req: PayloadRequest): Promise<ParsedChatBody> {
  const body = (await req.json?.().catch(() => null)) as {
    message?: string
    session_id?: string
    sessionId?: string
    channel?: string
    turnstile_token?: string | null
  } | null
  return {
    message: String(body?.message ?? ''),
    sessionId: String(body?.session_id ?? body?.sessionId ?? 'web-demo'),
    channel: String(body?.channel ?? 'web').toLowerCase() || 'web',
    turnstileToken: body?.turnstile_token ?? null,
  }
}

function remoteIp(req: PayloadRequest): string {
  return req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
}

const RESTING =
  'The assistant is resting for today. Please try again later or contact support.'

async function entryBlock(
  env: EdgeEnv,
  limiter: EdgeLimiterLike,
  input: { channel: string; message: string; ip: string; sessionId: string; startedAt: number },
): Promise<string | null> {
  if (!env.chatEnabled || input.channel !== 'web') return RESTING
  if (!input.message || input.message.length > 2000) return 'Please send a short message.'
  if (await limiter.budgetExceeded(new Date(input.startedAt))) return RESTING
  const overIp = await limiter.checkRate('ip', input.ip, env.rateIpPerMinute, input.startedAt)
  const overSession = await limiter.checkRate(
    'session',
    `web:${input.sessionId}`,
    env.rateSessionPerMinute,
    input.startedAt,
  )
  return overIp || overSession ? 'Too many messages. Try again in a minute.' : null
}

type ResolvedDeps = Omit<AgentChatDeps, 'now'> & { configured: boolean; now: () => number }

function resolveDeps(deps: Partial<AgentChatDeps>): ResolvedDeps {
  const env = deps.env ?? edgeEnvFromProcess()
  const configured = Boolean(deps.invokeStrands || env.functionName)
  return {
    env,
    limiter:
      deps.limiter ??
      createEdgeLimiter({
        databaseUrl: process.env.DATABASE_URL,
        dailyBudgetUsd: env.dailyBudgetUsd,
        inputUsdPerMillion: env.inputUsdPerMillion,
        outputUsdPerMillion: env.outputUsdPerMillion,
      }),
    configured,
    invokeStrands:
      deps.invokeStrands ?? ((payload) => defaultInvokeStrands(env, payload)),
    loadHistory: deps.loadHistory ?? loadHistoryDefault,
    saveTurn: deps.saveTurn ?? saveTurnDefault,
    getCustomerId: deps.getCustomerId ?? currentCustomerId,
    signIdentity:
      deps.signIdentity ??
      ((customerId: number) => {
        try {
          return signAgentIdentity(customerId)
        } catch {
          return null
        }
      }),
    verifyTurnstile: deps.verifyTurnstile ?? verifyTurnstileDefault,
    now: deps.now ?? (() => Date.now()),
  }
}

async function streamStrandsTurn(args: {
  resolved: ResolvedDeps
  req: PayloadRequest
  parsed: ParsedChatBody
  history: ChatTurn[]
  customerId: number | null
  identityToken: string | null
  startedAt: number
  emit: (payload: Record<string, unknown>) => void
}): Promise<void> {
  const { resolved, req, parsed, history, customerId, identityToken, startedAt, emit } = args
  const lines = await resolved.invokeStrands({
    headers: identityToken ? { 'x-agent-identity': identityToken } : {},
    body: { message: parsed.message, channel: parsed.channel, userId: parsed.sessionId, history },
  })
  let buffer = ''
  let sawDone = false
  for await (const chunk of lines) {
    const split = splitNdjson(buffer, chunk)
    buffer = split.rest
    for (const line of split.lines) {
      let raw: unknown
      try {
        raw = JSON.parse(line)
      } catch {
        continue
      }
      const translated = translateStrandsEvent(raw)
      if (!translated) continue
      if (translated.done) {
        sawDone = true
        await resolved.limiter.recordUsage(
          (raw as { usage?: TokenUsage | null }).usage ?? null,
          new Date(startedAt),
        )
        await resolved.saveTurn({
          req,
          userId: parsed.sessionId,
          userText: parsed.message,
          answer: String(translated.answer ?? ''),
          handoff: Boolean(translated.handoff),
          customerId,
        })
      }
      emit(translated)
    }
  }
  if (!sawDone) emit({ error: 'The assistant is temporarily unavailable.' })
}

export function createAgentChatEndpoint(deps: Partial<AgentChatDeps> = {}) {
  const resolved = resolveDeps(deps)

  return async function agentChatHandler(req: PayloadRequest): Promise<Response> {
    const parsed = await parseChatBody(req)
    const startedAt = resolved.now()
    const ip = remoteIp(req)
    const blocked = (text: string): Response =>
      new Response(sseFrame({ error: text }), {
        headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
      })

    const blockedText = await entryBlock(resolved.env, resolved.limiter, {
      channel: parsed.channel,
      message: parsed.message,
      ip,
      sessionId: parsed.sessionId,
      startedAt,
    })
    if (blockedText) return blocked(blockedText)
    if (!resolved.configured) return blocked('The assistant is unavailable right now.')

    const history = await resolved.loadHistory(req, parsed.sessionId)
    if (resolved.env.turnstileSecret && history.length === 0) {
      const ok = await resolved.verifyTurnstile(parsed.turnstileToken, ip)
      if (!ok) return blocked('Please complete the security check.')
    }

    const customerId = await resolved.getCustomerId(req)
    const identityToken = customerId ? resolved.signIdentity(customerId) : null

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const encoder = new TextEncoder()
        try {
          await streamStrandsTurn({
            resolved,
            req,
            parsed,
            history,
            customerId,
            identityToken,
            startedAt,
            emit: (payload) => controller.enqueue(encoder.encode(sseFrame(payload))),
          })
        } catch (error) {
          console.error('[agent-chat edge] strands invoke failed', error)
          controller.enqueue(
            encoder.encode(sseFrame({ error: 'The assistant is temporarily unavailable.' })),
          )
        } finally {
          controller.close()
        }
      },
    })
    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'X-Accel-Buffering': 'no',
      },
    })
  }
}

export const agentChatEndpoint = createAgentChatEndpoint()
