import { createHmac } from 'crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Payload } from 'payload'

import {
  channelSettings,
  parseMetaQueueMessage,
  processMetaEvent,
  publishMetaEvent,
  receiveAzureMessages,
  receiveMetaMessages,
  sendMetaMessage,
  type MetaQueueEvent,
} from '../src/channels/metaQueue'
import { collectMetaEvents, handleMetaWebhook, verifySignature } from '../src/channels/metaWebhook'

class FakePayload {
  events = new Map<string, Record<string, unknown>>()
  conversations = new Map<string, Record<string, unknown>>()
  settings: Record<string, unknown> = { chatbot: { handoffMessage: 'A human will help you.' } }
  private nextId = 1

  async find({ collection, where }: { collection: string; where: Record<string, { equals?: unknown }> }) {
    if (collection === 'webhook-events') {
      const eventId = where.eventId?.equals
      return { docs: [...this.events.values()].filter((event) => event.eventId === eventId) }
    }
    if (collection === 'conversations') {
      const channel = where.channel?.equals
      const externalUserId = where.externalUserId?.equals
      return {
        docs: [...this.conversations.values()].filter(
          (conversation) =>
            conversation.channel === channel && conversation.externalUserId === externalUserId,
        ),
      }
    }
    return { docs: [] }
  }

  async create({ collection, data }: { collection: string; data: Record<string, unknown> }) {
    const doc: Record<string, unknown> = { id: this.nextId++, ...data }
    if (collection === 'webhook-events') this.events.set(String(doc.eventId), doc)
    if (collection === 'conversations') this.conversations.set(String(doc.id), doc)
    return doc
  }

  async update({
    collection,
    id,
    data,
  }: {
    collection: string
    id: number
    data: Record<string, unknown>
  }) {
    const map = collection === 'webhook-events' ? this.events : this.conversations
    const key =
      collection === 'webhook-events'
        ? [...this.events.entries()].find(([, value]) => value.id === id)?.[0]
        : String(id)
    const existing = key ? map.get(key) : undefined
    const doc = { ...existing, ...data, id }
    if (key) map.set(key, doc)
    return doc
  }

  async delete({ id }: { id: number }) {
    const key = [...this.events.entries()].find(([, value]) => value.id === id)?.[0]
    if (key) this.events.delete(key)
  }

  async findGlobal() {
    return this.settings
  }
}

function event(overrides: Partial<MetaQueueEvent> = {}): MetaQueueEvent {
  return {
    provider: 'meta',
    channel: 'messenger',
    pageId: 'page-1',
    senderId: 'customer-1',
    recipientId: 'page-1',
    messageId: 'msg-1',
    text: 'hello',
    isEcho: false,
    receivedAt: '2026-12-06T10:00:00.000Z',
    ...overrides,
  }
}

function createHmacForTest(raw: string): string {
  return createHmac('sha256', 'secret').update(raw).digest('hex')
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('meta queue events', () => {
  it('processes an inbound message and records the agent reply', async () => {
    const payload = new FakePayload() as unknown as Payload
    const send = vi.fn(async () => ({ messageId: 'bot-msg-1' }))
    const agentReply = vi.fn(async () => ({ answer: 'Hi there', handoff: false }))

    const result = await processMetaEvent(payload, event(), { agentReply, send })

    expect(result).toEqual({ processed: true, handoff: false })
    expect(agentReply).toHaveBeenCalledWith('hello', 'customer-1', 'messenger')
    expect(send).toHaveBeenCalledWith('', 'customer-1', 'Hi there', 'page-1')
    const conversation = [...(payload as unknown as FakePayload).conversations.values()][0]
    expect(conversation.status).toBe('open')
    expect(conversation.messages).toHaveLength(2)
    expect((conversation.messages as Array<Record<string, unknown>>)[1]).toMatchObject({
      direction: 'outbound',
      actor: 'agent',
      messageId: 'bot-msg-1',
    })
    expect([...(payload as unknown as FakePayload).events.values()][0].processedAt).toBeTruthy()
  })

  it('does not call the agent when the conversation is in human takeover', async () => {
    const fake = new FakePayload()
    fake.conversations.set('1', {
      id: 1,
      channel: 'messenger',
      externalUserId: 'customer-1',
      status: 'handoff',
      messages: [],
    })
    const agentReply = vi.fn(async () => ({ answer: 'should not run', handoff: false }))

    const result = await processMetaEvent(fake as unknown as Payload, event(), { agentReply })

    expect(result.handoff).toBe(true)
    expect(agentReply).not.toHaveBeenCalled()
    expect([...fake.conversations.values()][0].messages).toHaveLength(1)
  })

  it('treats a new human echo as human takeover and keeps it out of the agent', async () => {
    const fake = new FakePayload()
    fake.conversations.set('1', {
      id: 1,
      channel: 'messenger',
      externalUserId: 'customer-1',
      status: 'open',
      messages: [{ direction: 'outbound', text: 'bot reply', at: '2026-12-06T09:59:00Z', messageId: 'bot-1', actor: 'agent' }],
    })
    const agentReply = vi.fn(async () => ({ answer: 'should not run', handoff: false }))

    const result = await processMetaEvent(
      fake as unknown as Payload,
      event({
        isEcho: true,
        senderId: 'page-1',
        recipientId: 'customer-1',
        messageId: 'human-1',
        text: 'I can help from here',
      }),
      { agentReply },
    )

    expect(result).toEqual({ processed: true, handoff: true })
    expect(agentReply).not.toHaveBeenCalled()
    const conversation = [...fake.conversations.values()][0]
    expect(conversation.status).toBe('handoff')
    expect(conversation.handoffReason).toBe('human_reply')
    expect(conversation.messages).toHaveLength(2)
    expect((conversation.messages as Array<Record<string, unknown>>)[1]).toMatchObject({
      actor: 'human',
      messageId: 'human-1',
    })
  })

  it('ignores an echo of a bot message it already recorded', async () => {
    const fake = new FakePayload()
    fake.conversations.set('1', {
      id: 1,
      channel: 'messenger',
      externalUserId: 'customer-1',
      status: 'open',
      messages: [{ direction: 'outbound', text: 'bot reply', at: '2026-12-06T09:59:00Z', messageId: 'bot-1', actor: 'agent' }],
    })

    const result = await processMetaEvent(
      fake as unknown as Payload,
      event({ isEcho: true, senderId: 'page-1', recipientId: 'customer-1', messageId: 'bot-1' }),
    )

    expect(result.skipped).toBe('duplicate message')
    expect(([...fake.conversations.values()][0].messages as unknown[]).length).toBe(1)
  })

  it('parses valid and invalid queue messages', () => {
    const value = event()
    expect(parseMetaQueueMessage(JSON.stringify(value))).toEqual(value)
    expect(parseMetaQueueMessage('not json')).toBeNull()
    expect(parseMetaQueueMessage(JSON.stringify({ provider: 'meta' }))).toBeNull()
  })

  it('publishes the event to the configured queue', async () => {
    vi.stubEnv('WEBHOOK_QUEUE_URL', 'https://sqs.example/queue')
    const sender = vi.fn(async () => undefined)

    await publishMetaEvent(event(), sender)

    expect(sender).toHaveBeenCalledWith(event(), 'https://sqs.example/queue')
  })

})

describe('meta queue consumer', () => {
  it('receives an SQS message, processes it and deletes it', async () => {
    const send = vi.fn(async (command: { constructor: { name: string } }) => {
      if (command.constructor.name === 'ReceiveMessageCommand') {
        return { Messages: [{ Body: JSON.stringify(event()), ReceiptHandle: 'receipt-1' }] }
      }
      return {}
    })
    const onEvent = vi.fn(async () => undefined)
    const client = { send } as never

    const count = await receiveMetaMessages('https://sqs.example/queue', onEvent, {
      client,
      max: 1,
      waitSeconds: 0,
    })

    expect(count).toBe(1)
    expect(onEvent).toHaveBeenCalledWith(event())
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('receives and deletes an Azure Storage Queue message', async () => {
    const deleteMessage = vi.fn(async () => undefined)
    const client = {
      receiveMessages: vi.fn(async () => ({
        receivedMessageItems: [
          { messageText: JSON.stringify(event()), messageId: 'm1', popReceipt: 'p1' },
        ],
      })),
      deleteMessage,
    }
    const onEvent = vi.fn(async () => undefined)

    const count = await receiveAzureMessages(onEvent, { client: client as never })

    expect(count).toBe(1)
    expect(onEvent).toHaveBeenCalledWith(event())
    expect(deleteMessage).toHaveBeenCalledWith('m1', 'p1')
  })
})

describe('meta graph send', () => {
  it('uses the current Graph version, Bearer auth and RESPONSE messaging type', async () => {
    const fetchMock = vi.fn(async () => Response.json({ message_id: 'mid-1' }))
    vi.stubGlobal('fetch', fetchMock)

    const result = await sendMetaMessage('page-token', 'customer-1', 'hello', 'page-1')

    expect(result.messageId).toBe('mid-1')
    expect(fetchMock).toHaveBeenCalledWith(
      'https://graph.facebook.com/v27.0/page-1/messages',
      expect.objectContaining({
        method: 'POST',
        headers: {
          Authorization: 'Bearer page-token',
          'Content-Type': 'application/json',
        },
      }),
    )
    const call = fetchMock.mock.calls[0] as unknown as [string, { body: string }]
    const body = JSON.parse(call[1].body) as Record<string, unknown>
    expect(body).toMatchObject({
      recipient: { id: 'customer-1' },
      messaging_type: 'RESPONSE',
      message: { text: 'hello' },
    })
  })
})

describe('meta webhook parsing', () => {
  it('collects inbound and echo events with the right customer id', () => {
    const events = collectMetaEvents({
      object: 'instagram',
      entry: [
        {
          id: 'page-1',
          messaging: [
            { sender: { id: 'customer-1' }, message: { mid: 'm1', text: 'hello' } },
            {
              sender: { id: 'page-1' },
              recipient: { id: 'customer-1' },
              message: { mid: 'm2', text: 'human reply', is_echo: true },
            },
          ],
        },
      ],
    })

    expect(events).toHaveLength(2)
    expect(events[0]).toMatchObject({ channel: 'instagram', senderId: 'customer-1', isEcho: false })
    expect(events[1]).toMatchObject({
      channel: 'instagram',
      senderId: 'page-1',
      recipientId: 'customer-1',
      isEcho: true,
    })
  })

  it('verifies the Meta signature', () => {
    const raw = JSON.stringify({ object: 'page' })
    const header = `sha256=${createHmacForTest(raw)}`
    expect(verifySignature('secret', header, raw)).toBe(true)
  })

  it('processes inline when no queue is configured', async () => {
    const fake = new FakePayload()
    fake.conversations.set('1', {
      id: 1,
      channel: 'messenger',
      externalUserId: 'customer-1',
      status: 'handoff',
      messages: [],
    })
    vi.stubEnv('META_APP_SECRET', 'secret')
    const raw = JSON.stringify({
      object: 'page',
      entry: [
        {
          id: 'page-1',
          messaging: [{ sender: { id: 'customer-1' }, message: { mid: 'm-inline', text: 'hello' } }],
        },
      ],
    })
    const header = `sha256=${createHmacForTest(raw)}`

    const result = await handleMetaWebhook(
      fake as unknown as Payload,
      {} as never,
      new Headers({ 'x-hub-signature-256': header }),
      raw,
    )

    expect(result).toEqual({ ok: true, queued: 0, processed: 1 })
    expect([...fake.conversations.values()][0].messages).toHaveLength(1)
    expect([...fake.events.values()][0].processedAt).toBeTruthy()
  })

  it('rejects a bad signature before writing anything', async () => {
    const fake = new FakePayload()
    vi.stubEnv('META_APP_SECRET', 'secret')

    const result = await handleMetaWebhook(
      fake as unknown as Payload,
      {} as never,
      new Headers({ 'x-hub-signature-256': 'sha256=bad' }),
      '{}',
    )

    expect(result).toEqual({ ok: false, reason: 'invalid signature' })
    expect(fake.events.size).toBe(0)
  })
})

describe('channel disabled recording', () => {
  it('records but never auto-replies when the channel is disabled', async () => {
    const fake = new FakePayload()
    fake.settings = { chatbot: { messengerEnabled: false, handoffMessage: 'A human will help you.' } }
    const agentReply = vi.fn(async () => ({ answer: 'should not run', handoff: false }))
    const send = vi.fn(async () => ({ messageId: 'x' }))

    const result = await processMetaEvent(fake as unknown as Payload, event(), { agentReply, send })

    expect(result).toEqual({ processed: true, skipped: 'channel disabled' })
    expect(agentReply).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    const conversation = [...fake.conversations.values()][0]
    expect(conversation.messages).toHaveLength(1)
    expect((conversation.messages as Array<Record<string, unknown>>)[0]).toMatchObject({
      direction: 'inbound',
      actor: 'customer',
    })
  })
})

describe('channelSettings', () => {
  it('enables channels by default when settings do not disable them', () => {
    expect(channelSettings({}, 'messenger').enabled).toBe(true)
    expect(channelSettings({}, 'instagram').enabled).toBe(true)
  })

  it('honours per-channel Payload settings', () => {
    const settings = { chatbot: { messengerEnabled: false, instagramEnabled: true } }
    expect(channelSettings(settings, 'messenger').enabled).toBe(false)
    expect(channelSettings(settings, 'instagram').enabled).toBe(true)
  })

  it('disables every channel when CHAT_ENABLED=false (v3 IaC chatbot off)', () => {
    vi.stubEnv('CHAT_ENABLED', 'false')
    const settings = { chatbot: { messengerEnabled: true, instagramEnabled: true } }
    expect(channelSettings(settings, 'messenger').enabled).toBe(false)
    expect(channelSettings(settings, 'instagram').enabled).toBe(false)
  })
})