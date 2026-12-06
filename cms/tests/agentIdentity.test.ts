import { describe, expect, it } from 'vitest'
import type { PayloadRequest } from 'payload'

import {
  agentGuestToken,
  requireAgent,
} from '../src/endpoints/agentAuth'
import { signAgentIdentity, verifyAgentIdentity } from '../src/lib/agentIdentity'

function request(headers: Record<string, string>): PayloadRequest {
  return { headers: new Headers(headers) } as PayloadRequest
}

describe('agent identity', () => {
  it('signs and verifies a customer id', () => {
    process.env.AGENT_IDENTITY_SECRET = 'agent-identity-secret-at-least-32-characters'
    const token = signAgentIdentity(42)

    expect(verifyAgentIdentity(token)).toBe(42)
  })

  it('rejects tampered and expired tokens', () => {
    process.env.AGENT_IDENTITY_SECRET = 'agent-identity-secret-at-least-32-characters'
    const token = signAgentIdentity(42)

    expect(verifyAgentIdentity(`${token}x`)).toBeNull()
    expect(verifyAgentIdentity(token, Math.floor(Date.now() / 1000) + 4000)).toBeNull()
  })

  it('derives a stable guest cart token', () => {
    expect(agentGuestToken('web', 'session-1')).toBe(agentGuestToken('web', 'session-1'))
    expect(agentGuestToken('web', 'session-1')).not.toBe(agentGuestToken('messenger', 'session-1'))
  })
})

describe('agent authentication', () => {
  it('rejects a missing or wrong service token', () => {
    process.env.AGENT_SERVICE_TOKEN = 'service-token-at-least-32-characters'
    expect(requireAgent(request({}))).toBeInstanceOf(Response)
    expect(requireAgent(request({ 'x-agent-token': 'wrong' }))).toBeInstanceOf(Response)
  })

  it('returns the injected identity', () => {
    process.env.AGENT_SERVICE_TOKEN = 'service-token-at-least-32-characters'
    const identity = requireAgent(
      request({
        'x-agent-token': 'service-token-at-least-32-characters',
        'x-agent-channel': 'web',
        'x-agent-user-id': 'session-1',
        'x-agent-customer-id': '7',
      }),
    )

    expect(identity).toMatchObject({
      channel: 'web',
      userId: 'session-1',
      customerId: 7,
    })
  })
})
