import { useRef, useState } from 'react'
import { Turnstile } from '@marsidev/react-turnstile'
import { Loader2, MessageCircle, Send, X } from 'lucide-react'

import { streamChat, type Citation } from '../../services/chat'
import { captureException } from '../../lib/sentry'
import { TURNSTILE_SITE_KEY } from '../../lib/runtimeConfig'
import { Button } from '../ui/button'
import { Input } from '../ui/input'

type Message = {
  role: 'user' | 'assistant'
  text: string
  citations?: Citation[]
  handoff?: boolean
}

export function ChatWidget() {
  const [open, setOpen] = useState(false)
  const [messages, setMessages] = useState<Message[]>([
    {
      role: 'assistant',
      text: 'Hi! I can help you find a product, check shipping, or look up an order. What are you looking for?',
    },
  ])
  const [input, setInput] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null)
  const sessionId = useRef(crypto.randomUUID())
  const turnstileSiteKey = TURNSTILE_SITE_KEY

  const send = async (event: React.FormEvent) => {
    event.preventDefault()
    const text = input.trim()
    if (!text || streaming) return
    if (turnstileSiteKey && !turnstileToken) {
      setError('Waiting for the security check. Try again in a moment.')
      return
    }
    setInput('')
    setError(null)
    setMessages((current) => [
      ...current,
      { role: 'user', text },
      { role: 'assistant', text: '' },
    ])
    setStreaming(true)
    let answer = ''
    let citations: Citation[] = []
    try {
      await streamChat(text, sessionId.current, {
        onDelta: (delta) => {
          answer += delta
          setMessages((current) => {
            const next = [...current]
            next[next.length - 1] = { role: 'assistant', text: answer }
            return next
          })
        },
        onReplace: (replacement) => {
          answer = replacement
          setMessages((current) => {
            const next = [...current]
            next[next.length - 1] = { role: 'assistant', text: answer }
            return next
          })
        },
        onCitations: (nextCitations) => {
          citations = nextCitations
        },
        onDone: (done) => {
          setMessages((current) => {
            const next = [...current]
            next[next.length - 1] = {
              role: 'assistant',
              text: answer,
              citations: done.citations.length > 0 ? done.citations : citations,
              handoff: done.handoff,
            }
            return next
          })
        },
      }, 'web', turnstileToken)
    } catch (err) {
      captureException(err, { source: 'chat' })
      setError(err instanceof Error ? err.message : 'Assistant unavailable')
    } finally {
      setStreaming(false)
    }
  }

  return (
    <>
      {open && (
        <div className="fixed bottom-24 right-4 z-[60] w-[calc(100vw-2rem)] max-w-sm border border-border bg-background shadow-xl">
          <header className="flex items-center justify-between border-b border-border p-4">
            <div>
              <p className="text-xs font-bold uppercase tracking-widest">dionola assistant</p>
              <p className="text-[10px] text-muted-foreground">English · Taglish · Tagalog</p>
            </div>
            <button onClick={() => setOpen(false)} aria-label="Close chat">
              <X className="w-4 h-4" />
            </button>
          </header>
          <div className="h-80 space-y-3 overflow-y-auto p-4">
            {messages.map((message, index) => (
              <div
                key={`${message.role}-${index}`}
                className={`text-xs leading-relaxed ${message.role === 'user' ? 'text-right' : ''}`}
              >
                <div
                  className={`inline-block max-w-[85%] p-3 ${
                    message.role === 'user' ? 'bg-black text-white' : 'bg-secondary'
                  }`}
                >
                  {message.text}
                </div>
                {message.citations && message.citations.length > 0 && (
                  <div className="mt-1 space-y-1 text-[10px] text-muted-foreground">
                    {message.citations.map((citation) => (
                      <a
                        key={`${citation.title}-${citation.url}`}
                        href={citation.url}
                        className="block underline underline-offset-2"
                      >
                        Source: {citation.title}
                      </a>
                    ))}
                  </div>
                )}
                {message.handoff && (
                  <p className="mt-1 text-[10px] uppercase tracking-widest text-amber-700">
                    Human handoff requested
                  </p>
                )}
              </div>
            ))}
            {streaming && (
              <p className="text-[10px] text-muted-foreground flex items-center gap-2">
                <Loader2 className="w-3 h-3 animate-spin" /> Thinking…
              </p>
            )}
          </div>
          {turnstileSiteKey && (
            <Turnstile
              siteKey={turnstileSiteKey}
              options={{ size: 'invisible', appearance: 'interaction-only' }}
              onSuccess={setTurnstileToken}
              onExpire={() => setTurnstileToken(null)}
            />
          )}
          <form onSubmit={send} className="flex gap-2 border-t border-border p-3">
            <Input
              value={input}
              onChange={(event) => setInput(event.target.value)}
              placeholder="Ask about a product or shipping…"
              className="h-10 rounded-none text-xs"
              aria-label="Chat message"
            />
            <Button type="submit" disabled={streaming || !input.trim()} className="h-10 w-10 rounded-none p-0">
              <Send className="w-4 h-4" />
            </Button>
          </form>
          {error && <p className="px-4 pb-3 text-[10px] text-destructive">{error}</p>}
        </div>
      )}
      <button
        onClick={() => setOpen((value) => !value)}
        className="fixed bottom-6 right-4 z-[60] flex h-12 w-12 items-center justify-center rounded-full bg-black text-white shadow-lg"
        aria-label="Open shopping assistant"
      >
        <MessageCircle className="w-5 h-5" />
      </button>
    </>
  )
}
