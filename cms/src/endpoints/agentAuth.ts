import { createHash, timingSafeEqual } from 'crypto'
import type { PayloadRequest } from 'payload'

import { currentCustomerId } from './cartHelpers'
import { signAgentIdentity } from '../lib/agentIdentity'

export type AgentIdentity = {
  channel: string
  userId: string
  customerId: number | null
  guestToken: string
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

export function agentGuestToken(channel: string, userId: string): string {
  return createHash('sha256').update(`agent:${channel}:${userId}`).digest('hex')
}

export function requireAgent(req: PayloadRequest): AgentIdentity | Response {
  const expected = process.env.AGENT_SERVICE_TOKEN
  const provided = req.headers.get('x-agent-token') ?? ''
  if (!expected || !safeEqual(provided, expected)) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const channel = req.headers.get('x-agent-channel') || 'web'
  const userId = req.headers.get('x-agent-user-id') || ''
  if (!userId) return Response.json({ error: 'Missing agent user' }, { status: 400 })
  const rawCustomer = req.headers.get('x-agent-customer-id')
  const customerId = rawCustomer ? Number(rawCustomer) : null
  return {
    channel,
    userId,
    customerId: Number.isInteger(customerId) && Number(customerId) > 0 ? customerId : null,
    guestToken: agentGuestToken(channel, userId),
  }
}

export async function agentIdentityEndpoint(req: PayloadRequest): Promise<Response> {
  try {
    const customerId = await currentCustomerId(req)
    if (!customerId) return Response.json({ error: 'Sign in required' }, { status: 401 })
    return Response.json({ token: signAgentIdentity(customerId) })
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : 'Identity failed' },
      { status: 500 },
    )
  }
}
