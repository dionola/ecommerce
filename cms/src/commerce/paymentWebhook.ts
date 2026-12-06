import { createHmac, timingSafeEqual } from 'crypto'
import type { Payload, PayloadRequest } from 'payload'
import Stripe from 'stripe'

import { markOrderPaid } from './checkout'

type PaymongoSession = {
  id?: string
  attributes?: {
    reference_number?: string
    status?: string
    metadata?: { order_number?: string }
    payment_intent?: { id?: string }
    payments?: Array<{ id?: string; attributes?: { status?: string } }>
  }
}

type PaymongoEvent = {
  data?: {
    id?: string
    type?: string
    attributes?: {
      type?: string
      data?: PaymongoSession
    }
    data?: PaymongoSession
  }
}

function eventTypeFrom(envelope: PaymongoEvent['data']): string {
  return String(envelope?.type ?? envelope?.attributes?.type ?? '')
}

function sessionFrom(envelope: PaymongoEvent['data']): PaymongoSession | undefined {
  return envelope?.data ?? envelope?.attributes?.data
}

function paidPayment(session: PaymongoSession | undefined) {
  return session?.attributes?.payments?.find((payment) => payment.attributes?.status === 'paid')
}

function eventIdFrom(
  envelope: PaymongoEvent['data'],
  eventType: string,
  paid: ReturnType<typeof paidPayment>,
  session: PaymongoSession | undefined,
): string {
  if (envelope?.id) return envelope.id
  if (!eventType) return ''
  const reference = paid?.id || session?.attributes?.payment_intent?.id || session?.id || ''
  return `${eventType}:${reference}`
}

export function parsePaymongoEvent(body: PaymongoEvent) {
  const envelope = body.data
  const eventType = eventTypeFrom(envelope)
  const session = sessionFrom(envelope)
  const paid = paidPayment(session)
  const eventId = eventIdFrom(envelope, eventType, paid, session)
  const orderNumber =
    session?.attributes?.reference_number || session?.attributes?.metadata?.order_number
  const paymentReference =
    paid?.id || session?.attributes?.payment_intent?.id || session?.id
  return { eventType, eventId, orderNumber, paymentReference }
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

function verifySignature(secret: string, header: string, raw: string): boolean {
  const parts = Object.fromEntries(
    header.split(',').map((part) => {
      const [key, ...rest] = part.trim().split('=')
      return [key, rest.join('=')]
    }),
  )
  if (!parts.t || !parts.te) return false
  const expected = createHmac('sha256', secret).update(`${parts.t}.${raw}`).digest('hex')
  return safeEqual(parts.te, expected) || (Boolean(parts.li) && safeEqual(parts.li, expected))
}

export async function handleStripeWebhook(
  payload: Payload,
  req: PayloadRequest,
  headers: Headers,
  raw: string,
): Promise<{ ok: boolean; reason?: string }> {
  const secret = process.env.STRIPE_WEBHOOK_SECRET
  const signature = headers.get('stripe-signature') ?? ''
  if (!secret || !signature) return { ok: false, reason: 'Stripe webhook is not configured' }

  let event: Stripe.Event
  try {
    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY || 'sk_test_placeholder')
    event = stripe.webhooks.constructEvent(raw, signature, secret)
  } catch {
    return { ok: false, reason: 'invalid signature' }
  }

  const duplicate = await payload.find({
    collection: 'webhook-events',
    where: { eventId: { equals: event.id } },
    limit: 1,
    overrideAccess: true,
  })
  if (duplicate.docs[0]) return { ok: true }
  await payload.create({
    collection: 'webhook-events',
    data: {
      provider: 'stripe',
      eventId: event.id,
      payload: event as never,
      processedAt: new Date().toISOString(),
    } as never,
    overrideAccess: true,
  })

  if (event.type !== 'checkout.session.completed') return { ok: true }
  const session = event.data.object as Stripe.Checkout.Session
  const orderNumber = session.metadata?.order_number
  if (!orderNumber) return { ok: true }
  const found = await payload.find({
    collection: 'orders',
    where: { orderNumber: { equals: orderNumber } },
    limit: 1,
    depth: 2,
    overrideAccess: true,
  })
  const order = found.docs[0] as unknown as Record<string, unknown> | undefined
  if (order) {
    await markOrderPaid(payload, req, order, 'Stripe webhook: checkout.session.completed', session.id)
  }
  return { ok: true }
}

export async function handlePaymongoWebhook(
  payload: Payload,
  req: PayloadRequest,
  headers: Headers,
  raw: string,
): Promise<{ ok: boolean; reason?: string }> {
  const secret = process.env.PAYMONGO_WEBHOOK_SECRET
  const header = headers.get('paymongo-signature') ?? ''
  if (!secret || !verifySignature(secret, header, raw)) {
    return { ok: false, reason: 'invalid signature' }
  }

  let event: PaymongoEvent
  try {
    event = JSON.parse(raw) as PaymongoEvent
  } catch {
    return { ok: false, reason: 'invalid json' }
  }
  const parsed = parsePaymongoEvent(event)
  const eventId = parsed.eventId
  if (!eventId) return { ok: false, reason: 'missing event id' }
  const duplicate = await payload.find({
    collection: 'webhook-events',
    where: { eventId: { equals: eventId } },
    limit: 1,
    overrideAccess: true,
  })
  if (duplicate.docs[0]) return { ok: true }

  await payload.create({
    collection: 'webhook-events',
    data: {
      provider: 'paymongo',
      eventId,
      payload: event as never,
      processedAt: new Date().toISOString(),
    } as never,
    overrideAccess: true,
  })

  if (!parsed.eventType.includes('paid')) return { ok: true }
  if (!parsed.orderNumber) return { ok: true }

  const found = await payload.find({
    collection: 'orders',
    where: { orderNumber: { equals: parsed.orderNumber } },
    limit: 1,
    depth: 2,
    overrideAccess: true,
  })
  const order = found.docs[0] as unknown as Record<string, unknown> | undefined
  if (order) {
    await markOrderPaid(
      payload,
      req,
      order,
      `PayMongo webhook: ${parsed.eventType}`,
      parsed.paymentReference,
    )
  }
  return { ok: true }
}
