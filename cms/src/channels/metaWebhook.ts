import { createHmac, timingSafeEqual } from 'crypto'
import type { Payload, PayloadRequest } from 'payload'

import { channelFor, processMetaEvent, publishMetaEvent, type MetaQueueEvent } from './metaQueue'

type MetaMessaging = {
  sender?: { id?: string }
  recipient?: { id?: string }
  message?: {
    mid?: string
    text?: string
    is_echo?: boolean
  }
}

type MetaBody = {
  object?: string
  entry?: Array<{
    id?: string
    messaging?: MetaMessaging[]
  }>
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

export function verifyChallenge(req: PayloadRequest): string | null {
  const mode = req.searchParams?.get('hub.mode')
  const token = req.searchParams?.get('hub.verify_token')
  const challenge = req.searchParams?.get('hub.challenge')
  if (mode === 'subscribe' && token && challenge && token === process.env.META_VERIFY_TOKEN) {
    return challenge
  }
  return null
}

export function verifySignature(secret: string, header: string, raw: string): boolean {
  const expected = `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`
  return safeEqual(header, expected)
}

export function collectMetaEvents(body: MetaBody): MetaQueueEvent[] {
  const events: MetaQueueEvent[] = []
  for (const entry of body.entry ?? []) {
    for (const event of entry.messaging ?? []) {
      if (!event.message || !event.sender?.id) continue
      const text = event.message.text?.trim()
      const messageId = event.message.mid
      if (!text || !messageId) continue
      const isEcho = Boolean(event.message.is_echo)
      const recipientId = event.recipient?.id
      if (isEcho && !recipientId) continue
      events.push({
        provider: 'meta',
        channel: channelFor(body.object),
        pageId: entry.id,
        senderId: event.sender.id,
        recipientId,
        messageId,
        text,
        isEcho,
        receivedAt: new Date().toISOString(),
      })
    }
  }
  return events
}

export async function handleMetaWebhook(
  payload: Payload,
  req: PayloadRequest,
  headers: Headers,
  raw: string,
): Promise<{
  ok: boolean
  status?: number
  reason?: string
  queued?: number
  processed?: number
}> {
  const secret = process.env.META_APP_SECRET
  if (!secret) return { ok: false, reason: 'Meta app secret is not configured' }
  if (!verifySignature(secret, headers.get('x-hub-signature-256') ?? '', raw)) {
    return { ok: false, reason: 'invalid signature' }
  }

  let body: MetaBody
  try {
    body = JSON.parse(raw) as MetaBody
  } catch {
    return { ok: false, reason: 'invalid json' }
  }

  let queued = 0
  let processed = 0
  for (const event of collectMetaEvents(body)) {
    const duplicate = await payload.find({
      collection: 'webhook-events',
      where: { eventId: { equals: event.messageId } },
      limit: 1,
      overrideAccess: true,
    })
    if (duplicate.docs[0]) continue
    let created: Record<string, unknown>
    try {
      created = (await payload.create({
        collection: 'webhook-events',
        data: {
          provider: 'meta',
          eventId: event.messageId,
          payload: event as never,
          processedAt: null,
        } as never,
        overrideAccess: true,
      })) as unknown as Record<string, unknown>
    } catch (error) {
      console.error('[meta webhook] could not record the event', error)
      continue
    }

    try {
      if (process.env.WEBHOOK_QUEUE_URL) {
        await publishMetaEvent(event)
        queued += 1
      } else {
        await processMetaEvent(payload, event)
        processed += 1
      }
    } catch (error) {
      console.error('[meta webhook] queue or inline processing failed', error)
      await payload
        .delete({
          collection: 'webhook-events',
          id: Number(created.id),
          overrideAccess: true,
        })
        .catch(() => undefined)
      return { ok: false, status: 503, reason: 'Meta processing is temporarily unavailable' }
    }
  }
  return { ok: true, queued, processed }
}
