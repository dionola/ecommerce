import { createHmac, timingSafeEqual } from 'crypto'

type Payload = {
  sub: string
  exp: number
}

function secret(): string {
  const value = process.env.AGENT_IDENTITY_SECRET
  if (!value || value.length < 32) {
    throw new Error('AGENT_IDENTITY_SECRET must be at least 32 characters')
  }
  return value
}

function encode(payload: Payload): string {
  return Buffer.from(JSON.stringify(payload)).toString('base64url')
}

function sign(value: string): string {
  return createHmac('sha256', secret()).update(value).digest('base64url')
}

export function signAgentIdentity(customerId: number, ttlSeconds = 3600): string {
  const payload = encode({
    sub: String(customerId),
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  })
  return `${payload}.${sign(payload)}`
}

export function verifyAgentIdentity(token: string, nowSeconds = Math.floor(Date.now() / 1000)): number | null {
  const [payload, signature, ...extra] = token.split('.')
  if (!payload || !signature || extra.length > 0) return null
  const expected = Buffer.from(sign(payload))
  const provided = Buffer.from(signature)
  if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) return null
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Payload
    if (parsed.exp < nowSeconds || !parsed.sub) return null
    const id = Number(parsed.sub)
    return Number.isInteger(id) && id > 0 ? id : null
  } catch {
    return null
  }
}
