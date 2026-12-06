import { createHmac, timingSafeEqual } from 'crypto'
import * as Sentry from '@sentry/nextjs'
import type { Payload, PayloadRequest } from 'payload'

import { createTraceparent } from '../lib/trace'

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

function verifySignature(secret: string, header: string, raw: string): boolean {
  const expected = `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`
  return safeEqual(header, expected)
}

function channelFor(object: string | undefined): 'messenger' | 'instagram' {
  return object === 'instagram' ? 'instagram' : 'messenger'
}

async function sendMetaMessage(token: string, recipientId: string, text: string): Promise<void> {
  if (!token) {
    console.info(`[meta mock] -> ${recipientId}: ${text}`)
    return
  }
  const response = await fetch(`https://graph.facebook.com/v21.0/me/messages?access_token=${token}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ recipient: { id: recipientId }, message: { text } }),
  })
  if (!response.ok) throw new Error(`Meta send failed (${response.status})`)
}

async function agentReply(
  text: string,
  sessionId: string,
  channel: 'messenger' | 'instagram',
): Promise<{
  answer: string
  handoff: boolean
}> {
  const base = process.env.AGENT_URL || 'http://localhost:8002'
  const { traceparent, traceId } = createTraceparent()
  try {
    const response = await fetch(`${base}/chat/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        traceparent,
        'x-trace-id': traceId,
      },
      body: JSON.stringify({ message: text, session_id: sessionId, channel }),
    })
    if (!response.ok) throw new Error(`agent ${response.status}`)
    const body = (await response.json()) as { answer?: string; handoff?: boolean }
    return { answer: body.answer || 'Let me connect you to a human.', handoff: Boolean(body.handoff) }
  } catch (error) {
    Sentry.captureException(error, { tags: { trace_id: traceId, channel } })
    return {
      answer: 'I’m having trouble right now. Let me connect you to a human from our team.',
      handoff: true,
    }
  }
}

function channelSettings(settings: unknown, channel: 'messenger' | 'instagram') {
  const chatbot = ((settings as { chatbot?: Record<string, unknown> })?.chatbot ?? {}) as {
    messengerEnabled?: boolean
    instagramEnabled?: boolean
    handoffMessage?: string
  }
  return {
    enabled:
      channel === 'messenger'
        ? chatbot.messengerEnabled !== false
        : chatbot.instagramEnabled !== false,
    handoffMessage: chatbot.handoffMessage || 'I’m connecting you to a human from our team.',
  }
}

export async function handleMetaWebhook(
  payload: Payload,
  req: PayloadRequest,
  headers: Headers,
  raw: string,
): Promise<{ ok: boolean; reason?: string }> {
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
  const object = body.object
  const channel = channelFor(object)
  const settings = await payload.findGlobal({
    slug: 'settings',
    depth: 0,
    overrideAccess: true,
  })
  const config = channelSettings(settings, channel)
  if (!config.enabled) return { ok: true }

  for (const entry of body.entry ?? []) {
    for (const event of entry.messaging ?? []) {
      if (!event.message || event.message.is_echo || !event.sender?.id) continue
      const text = event.message.text?.trim()
      const messageId = event.message.mid
      if (!text || !messageId) continue

      const duplicate = await payload.find({
        collection: 'webhook-events',
        where: { eventId: { equals: messageId } },
        limit: 1,
        overrideAccess: true,
      })
      if (duplicate.docs[0]) continue
      await payload.create({
        collection: 'webhook-events',
        data: { provider: 'meta', eventId: messageId, payload: event as never, processedAt: new Date().toISOString() } as never,
        overrideAccess: true,
      })

      const existing = await payload.find({
        collection: 'conversations',
        where: {
          channel: { equals: channel },
          externalUserId: { equals: event.sender.id },
        },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      })
      const now = new Date().toISOString()
      const current = existing.docs[0] as unknown as Record<string, unknown> | undefined
      const messages = Array.isArray(current?.messages)
        ? (current?.messages as Array<Record<string, unknown>>)
        : []
      const inbound = [
        ...messages,
        { direction: 'inbound', text, at: now, messageId, actor: 'customer' },
      ]

      const conversation = current
        ? ((await payload.update({
            collection: 'conversations',
            id: Number(current.id),
            data: { messages: inbound, lastMessageAt: now } as never,
            overrideAccess: true,
          })) as unknown as Record<string, unknown>)
        : ((await payload.create({
            collection: 'conversations',
            data: {
              channel,
              externalUserId: event.sender.id,
              displayName: event.sender.id,
              status: 'open',
              messages: inbound,
              lastMessageAt: now,
            } as never,
            overrideAccess: true,
          })) as unknown as Record<string, unknown>)

      if (conversation.status === 'handoff') continue
      const reply = await agentReply(text, event.sender.id, channel)
      const outbound = [
        ...inbound,
        {
          direction: 'outbound',
          text: reply.handoff ? config.handoffMessage : reply.answer,
          at: new Date().toISOString(),
          actor: 'agent',
        },
      ]
      await payload.update({
        collection: 'conversations',
        id: Number(conversation.id),
        data: {
          messages: outbound,
          lastMessageAt: new Date().toISOString(),
          status: reply.handoff ? 'handoff' : 'open',
          handoffReason: reply.handoff ? 'agent_low_confidence' : undefined,
        } as never,
        overrideAccess: true,
      })
      await sendMetaMessage(
        process.env.META_PAGE_ACCESS_TOKEN ?? '',
        event.sender.id,
        reply.handoff ? config.handoffMessage : reply.answer,
      )
    }
  }
  return { ok: true }
}
