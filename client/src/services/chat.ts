const AGENT_URL = (import.meta.env.VITE_AGENT_URL || 'http://localhost:8000').replace(/\/$/, '')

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

export async function streamChat(
  message: string,
  sessionId: string,
  onDelta: (text: string) => void,
  onDone: (done: ChatDone) => void,
): Promise<void> {
  const response = await fetch(`${AGENT_URL}/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, session_id: sessionId }),
  })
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
        done?: boolean
        error?: string
      } & ChatDone
      if (payload.error) throw new Error(payload.error)
      if (payload.delta) onDelta(payload.delta)
      if (payload.done) onDone(payload)
    }
  }
}
