import { CMS_URL } from '../lib/cms'
import { setTraceId } from '../lib/sentry'
import { createTraceparent } from '../lib/trace'

import { AGENT_RUNTIME_URL, AGENT_VIA_CMS } from '../lib/runtimeConfig'

const AGENT_URL = AGENT_RUNTIME_URL

export interface Citation {
  title: string
  url: string
}

export interface ChatDone {
  intent: string
  confidence: number
  citations: Citation[]
  handoff: boolean
}

export interface ChatHandlers {
  onDelta: (text: string) => void
  onDone: (done: ChatDone) => void
  onReplace?: (text: string) => void
  onCitations?: (citations: Citation[]) => void
}

export async function fetchAgentIdentity(): Promise<string | null> {
  try {
    const response = await fetch(`${CMS_URL}/api/store/agent/identity`, {
      credentials: 'include',
    })
    if (!response.ok) return null
    const body = (await response.json()) as { token?: string }
    return body.token ?? null
  } catch {
    return null
  }
}

export async function streamChat(
  message: string,
  sessionId: string,
  handlers: ChatHandlers,
  channel = 'web',
  turnstileToken: string | null = null,
): Promise<void> {
  const identityToken = await fetchAgentIdentity()
  const { traceparent } = createTraceparent()
  // AWS: stream through the CMS edge (Strands Lambda has no public URL).
  // Everywhere else: stream from the agent service directly. Both speak
  // the same SSE dialect parsed below.
  const chatUrl = AGENT_VIA_CMS ? `${CMS_URL}/api/store/agent-chat` : `${AGENT_URL}/chat`
  const response = await fetch(chatUrl, {
    method: 'POST',
    credentials: AGENT_VIA_CMS ? 'include' : undefined,
    headers: {
      'Content-Type': 'application/json',
      traceparent,
    },
    body: JSON.stringify({
      message,
      session_id: sessionId,
      channel,
      identity_token: identityToken,
      turnstile_token: turnstileToken,
    }),
  })
  const traceId = response.headers.get('x-trace-id')
  if (traceId) setTraceId(traceId)
  if (!response.ok || !response.body) {
    throw new Error('The assistant is unavailable right now.')
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const events = buffer.split('\n\n')
    buffer = events.pop() ?? ''
    for (const event of events) {
      const line = event.split('\n').find((entry) => entry.startsWith('data: '))
      if (!line) continue
      const payload = JSON.parse(line.slice(6)) as {
        delta?: string
        replace?: string
        citations?: Citation[]
        done?: boolean
        error?: string
      } & ChatDone
      if (payload.error) throw new Error(payload.error)
      if (payload.replace) handlers.onReplace?.(payload.replace)
      if (payload.citations && !payload.done) handlers.onCitations?.(payload.citations)
      if (payload.delta) handlers.onDelta(payload.delta)
      if (payload.done) handlers.onDone(payload)
    }
  }
}
