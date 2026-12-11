import {
  DeleteMessageCommand,
  ReceiveMessageCommand,
  SendMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs'
import { QueueClient } from '@azure/storage-queue'
import { PubSub, type Message } from '@google-cloud/pubsub'
import * as Sentry from '@sentry/nextjs'
import type { Payload } from 'payload'

import { createTraceparent } from '../lib/trace'

export type MetaChannel = 'messenger' | 'instagram'

export type MetaQueueEvent = {
  provider: 'meta'
  channel: MetaChannel
  pageId?: string
  senderId: string
  recipientId?: string
  messageId: string
  text: string
  isEcho: boolean
  receivedAt: string
}

export type MetaQueueSender = (event: MetaQueueEvent, queueUrl: string) => Promise<void>

type ConversationMessage = {
  direction: 'inbound' | 'outbound'
  text: string
  at: string
  messageId?: string
  actor?: string
}

type Conversation = {
  id: number
  status?: string
  messages?: ConversationMessage[]
  [key: string]: unknown
}

let client: SQSClient | null = null

function sqs(): SQSClient {
  client ??= new SQSClient({ region: process.env.AWS_REGION })
  return client
}

function azureQueue(): QueueClient {
  const connectionString = process.env.AZURE_STORAGE_CONNECTION_STRING
  if (!connectionString) throw new Error('AZURE_STORAGE_CONNECTION_STRING is not configured')
  return new QueueClient(
    connectionString,
    process.env.AZURE_STORAGE_QUEUE_NAME || 'webhook',
  )
}

let pubsubClient: PubSub | null = null

function pubsub(): PubSub {
  pubsubClient ??= new PubSub({
    projectId: process.env.GOOGLE_CLOUD_PROJECT || process.env.GCP_PROJECT,
  })
  return pubsubClient
}

export function channelFor(object: string | undefined): MetaChannel {
  return object === 'instagram' ? 'instagram' : 'messenger'
}

export function channelSettings(settings: unknown, channel: MetaChannel) {
  const chatbot = ((settings as { chatbot?: Record<string, unknown> })?.chatbot ?? {}) as {
    messengerEnabled?: boolean
    instagramEnabled?: boolean
    handoffMessage?: string
  }
  // v3 shops: IaC sets CHAT_ENABLED=false when the chatbot feature is off.
  // The agent service is then not deployed at all, so Meta events are only
  // recorded for the human inbox and never auto-replied. Unset keeps the
  // legacy behaviour (Payload settings decide) for local development.
  const chatEnabled = process.env.CHAT_ENABLED !== 'false'
  return {
    enabled:
      chatEnabled &&
      (channel === 'messenger'
        ? chatbot.messengerEnabled !== false
        : chatbot.instagramEnabled !== false),
    handoffMessage: chatbot.handoffMessage || 'I’m connecting you to a human from our team.',
  }
}

export function metaGraphUrl(pageId?: string): string {
  const base = (process.env.META_GRAPH_BASE || 'https://graph.facebook.com').replace(/\/$/, '')
  const version = process.env.META_GRAPH_VERSION || 'v27.0'
  return `${base}/${version}/${pageId || 'me'}/messages`
}

export async function sendMetaMessage(
  token: string,
  recipientId: string,
  text: string,
  pageId?: string,
): Promise<{ messageId?: string }> {
  if (!token) {
    console.info(`[meta mock] -> ${recipientId}: ${text}`)
    return {}
  }
  const response = await fetch(metaGraphUrl(pageId), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      recipient: { id: recipientId },
      messaging_type: 'RESPONSE',
      message: { text },
    }),
  })
  if (!response.ok) throw new Error(`Meta send failed (${response.status})`)
  const body = (await response.json()) as { message_id?: string }
  return { messageId: body.message_id }
}

export async function agentReply(
  text: string,
  sessionId: string,
  channel: MetaChannel,
): Promise<{ answer: string; handoff: boolean }> {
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
    return {
      answer: body.answer || 'Let me connect you to a human.',
      handoff: Boolean(body.handoff),
    }
  } catch (error) {
    Sentry.captureException(error, { tags: { trace_id: traceId, channel } })
    return {
      answer: 'I’m having trouble right now. Let me connect you to a human from our team.',
      handoff: true,
    }
  }
}

export async function publishMetaEvent(
  event: MetaQueueEvent,
  sender?: MetaQueueSender,
): Promise<void> {
  if (sender) {
    await sender(event, process.env.WEBHOOK_QUEUE_URL ?? 'azure')
    return
  }
  if (process.env.AZURE_STORAGE_CONNECTION_STRING) {
    await azureQueue().sendMessage(JSON.stringify(event))
    return
  }
  if (process.env.PUBSUB_TOPIC) {
    await pubsub()
      .topic(process.env.PUBSUB_TOPIC)
      .publishMessage({ data: Buffer.from(JSON.stringify(event)) })
    return
  }
  const queueUrl = process.env.WEBHOOK_QUEUE_URL
  if (!queueUrl) throw new Error('WEBHOOK_QUEUE_URL, Azure Storage or Pub/Sub is required')
  await sqs().send(
    new SendMessageCommand({
      QueueUrl: queueUrl,
      MessageBody: JSON.stringify(event),
    }),
  )
}

export function parseMetaQueueMessage(body: string | undefined): MetaQueueEvent | null {
  if (!body) return null
  try {
    const value = JSON.parse(body) as Partial<MetaQueueEvent>
    if (
      value.provider !== 'meta' ||
      !value.messageId ||
      !value.text ||
      !value.channel ||
      typeof value.isEcho !== 'boolean' ||
      !value.senderId
    ) {
      return null
    }
    return value as MetaQueueEvent
  } catch {
    return null
  }
}

async function findEvent(payload: Payload, messageId: string) {
  const found = await payload.find({
    collection: 'webhook-events',
    where: { eventId: { equals: messageId } },
    limit: 1,
    overrideAccess: true,
  })
  return found.docs[0] as unknown as Record<string, unknown> | undefined
}

async function findConversation(
  payload: Payload,
  channel: MetaChannel,
  externalUserId: string,
): Promise<Conversation | undefined> {
  const found = await payload.find({
    collection: 'conversations',
    where: {
      channel: { equals: channel },
      externalUserId: { equals: externalUserId },
    },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  return found.docs[0] as unknown as Conversation | undefined
}

async function markProcessed(payload: Payload, messageId: string): Promise<void> {
  const event = await findEvent(payload, messageId)
  if (!event) return
  await payload.update({
    collection: 'webhook-events',
    id: Number(event.id),
    data: { processedAt: new Date().toISOString() } as never,
    overrideAccess: true,
  })
}

async function saveConversation(
  payload: Payload,
  conversation: Conversation | undefined,
  channel: MetaChannel,
  customerId: string,
  messages: ConversationMessage[],
  status: 'open' | 'handoff',
  handoffReason?: string,
): Promise<Conversation> {
  const now = new Date().toISOString()
  if (!conversation) {
    return (await payload.create({
      collection: 'conversations',
      data: {
        channel,
        externalUserId: customerId,
        displayName: customerId,
        status,
        messages,
        lastMessageAt: now,
        ...(handoffReason ? { handoffReason } : {}),
      } as never,
      overrideAccess: true,
    })) as unknown as Conversation
  }
  return (await payload.update({
    collection: 'conversations',
    id: Number(conversation.id),
    data: {
      messages,
      lastMessageAt: now,
      status,
      ...(handoffReason ? { handoffReason } : {}),
    } as never,
    overrideAccess: true,
  })) as unknown as Conversation
}

export type MetaDeps = {
  agentReply?: typeof agentReply
  send?: typeof sendMetaMessage
  now?: () => string
}

export async function processMetaEvent(
  payload: Payload,
  event: MetaQueueEvent,
  deps: MetaDeps = {},
): Promise<{ processed: boolean; skipped?: string; handoff?: boolean }> {
  let eventDoc = await findEvent(payload, event.messageId)
  if (!eventDoc) {
    eventDoc = (await payload.create({
      collection: 'webhook-events',
      data: {
        provider: 'meta',
        eventId: event.messageId,
        payload: event as never,
        processedAt: null,
      } as never,
      overrideAccess: true,
    })) as unknown as Record<string, unknown>
  }
  if (eventDoc.processedAt) return { processed: false, skipped: 'already processed' }
  const customerId = event.isEcho ? event.recipientId : event.senderId
  if (!customerId) return { processed: false, skipped: 'missing customer id' }
  const conversation = await findConversation(payload, event.channel, customerId)
  const messages = Array.isArray(conversation?.messages) ? conversation.messages : []
  const at = event.receivedAt || (deps.now ?? (() => new Date().toISOString()))()

  if (event.isEcho) {
    if (messages.some((message) => message.messageId === event.messageId)) {
      await markProcessed(payload, event.messageId)
      return { processed: false, skipped: 'duplicate message' }
    }
    const outbound: ConversationMessage[] = [
      ...messages,
      {
        direction: 'outbound',
        text: event.text,
        at,
        messageId: event.messageId,
        actor: 'human',
      },
    ]
    await saveConversation(payload, conversation, event.channel, customerId, outbound, 'handoff', 'human_reply')
    await markProcessed(payload, event.messageId)
    return { processed: true, handoff: true }
  }

  if (messages.some((message) => message.messageId === event.messageId)) {
    await markProcessed(payload, event.messageId)
    return { processed: false, skipped: 'duplicate message' }
  }
  const inbound: ConversationMessage[] = [
    ...messages,
    { direction: 'inbound', text: event.text, at, messageId: event.messageId, actor: 'customer' },
  ]
  if (conversation?.status === 'handoff') {
    await saveConversation(payload, conversation, event.channel, customerId, inbound, 'handoff')
    await markProcessed(payload, event.messageId)
    return { processed: true, handoff: true }
  }

  const settings = await payload.findGlobal({
    slug: 'settings',
    depth: 0,
    overrideAccess: true,
  })
  const config = channelSettings(settings, event.channel)
  if (!config.enabled) {
    // Channel disabled in Store settings (or CHAT_ENABLED=false from IaC):
    // record the inbound message for the human inbox, never auto-reply.
    await saveConversation(payload, conversation, event.channel, customerId, inbound, 'open')
    await markProcessed(payload, event.messageId)
    return { processed: true, skipped: 'channel disabled' }
  }
  const reply = await (deps.agentReply ?? agentReply)(event.text, customerId, event.channel)
  const outboundText = reply.handoff ? config.handoffMessage : reply.answer
  const sent = await (deps.send ?? sendMetaMessage)(
    process.env.META_PAGE_ACCESS_TOKEN ?? '',
    customerId,
    outboundText,
    event.pageId,
  )
  const outbound: ConversationMessage[] = [
    ...inbound,
    {
      direction: 'outbound',
      text: outboundText,
      at: (deps.now ?? (() => new Date().toISOString()))(),
      messageId: sent.messageId,
      actor: 'agent',
    },
  ]
  await saveConversation(
    payload,
    conversation,
    event.channel,
    customerId,
    outbound,
    reply.handoff ? 'handoff' : 'open',
    reply.handoff ? 'agent_low_confidence' : undefined,
  )
  await markProcessed(payload, event.messageId)
  return { processed: true, handoff: reply.handoff }
}

export async function receiveMetaMessages(
  queueUrl: string,
  onEvent: (event: MetaQueueEvent) => Promise<void>,
  options: { client?: SQSClient; max?: number; waitSeconds?: number } = {},
): Promise<number> {
  const sqsClient = options.client ?? sqs()
  const response = await sqsClient.send(
    new ReceiveMessageCommand({
      QueueUrl: queueUrl,
      MaxNumberOfMessages: options.max ?? 10,
      WaitTimeSeconds: options.waitSeconds ?? 20,
      VisibilityTimeout: 120,
    }),
  )
  let processed = 0
  for (const record of response.Messages ?? []) {
    const event = parseMetaQueueMessage(record.Body)
    if (!event || !record.ReceiptHandle) {
      console.error('[meta worker] invalid queue message', record.Body)
      if (record.ReceiptHandle) {
        await sqsClient.send(
          new DeleteMessageCommand({ QueueUrl: queueUrl, ReceiptHandle: record.ReceiptHandle }),
        )
      }
      continue
    }
    try {
      await onEvent(event)
      await sqsClient.send(
        new DeleteMessageCommand({ QueueUrl: queueUrl, ReceiptHandle: record.ReceiptHandle }),
      )
      processed += 1
    } catch (error) {
      console.error('[meta worker] processing failed; leaving the message for retry', error)
    }
  }
  return processed
}

export async function receivePubSubMessages(
  onEvent: (event: MetaQueueEvent) => Promise<void>,
  options: { client?: PubSub; subscription?: string; waitMs?: number } = {},
): Promise<number> {
  const subscription = (options.client ?? pubsub()).subscription(
    options.subscription ?? process.env.PUBSUB_SUBSCRIPTION ?? 'webhook',
  )
  let processed = 0
  const handler = (message: Message) => {
    void (async () => {
      const event = parseMetaQueueMessage(message.data.toString())
      if (!event) {
        console.error('[meta worker] invalid Pub/Sub message', message.data.toString())
        message.ack()
        return
      }
      try {
        await onEvent(event)
        message.ack()
        processed += 1
      } catch (error) {
        console.error('[meta worker] processing failed; leaving the message for retry', error)
        message.nack()
      }
    })()
  }
  subscription.on('message', handler)
  await new Promise((resolve) => setTimeout(resolve, options.waitMs ?? 20_000))
  subscription.removeListener('message', handler)
  return processed
}

export async function receiveAzureMessages(
  onEvent: (event: MetaQueueEvent) => Promise<void>,
  options: { client?: QueueClient; max?: number } = {},
): Promise<number> {
  const queue = options.client ?? azureQueue()
  const response = await queue.receiveMessages({
    numberOfMessages: options.max ?? 10,
    visibilityTimeout: 120,
  })
  let processed = 0
  for (const message of response.receivedMessageItems ?? []) {
    const event = parseMetaQueueMessage(message.messageText)
    if (!event) {
      console.error('[meta worker] invalid Azure queue message', message.messageText)
      await queue.deleteMessage(message.messageId, message.popReceipt)
      continue
    }
    try {
      await onEvent(event)
      await queue.deleteMessage(message.messageId, message.popReceipt)
      processed += 1
    } catch (error) {
      console.error('[meta worker] processing failed; leaving the message for retry', error)
    }
  }
  return processed
}
