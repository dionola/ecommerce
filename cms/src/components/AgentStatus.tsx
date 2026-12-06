import React from 'react'

type AgentStatus = {
  backend?: string
  kill_switch?: boolean
  budget_usd?: number
  usage?: { cost_php?: number; input_tokens?: number; output_tokens?: number }
  safety?: string
  checkpoint?: string
  provider?: { provider?: string; model?: string }
  observability?: { tracing?: boolean; sentry?: boolean }
}

const card: React.CSSProperties = {
  border: '1px solid var(--theme-elevation-150)',
  padding: '20px',
  background: 'var(--theme-elevation-0)',
}
const heading: React.CSSProperties = {
  textTransform: 'uppercase',
  letterSpacing: '0.16em',
  fontSize: '10px',
  color: 'var(--theme-elevation-400)',
  marginBottom: '12px',
}
const muted: React.CSSProperties = { color: 'var(--theme-elevation-400)', margin: 0 }

async function fetchStatus(): Promise<AgentStatus | null> {
  const base = process.env.AGENT_URL || 'http://localhost:8002'
  const token = process.env.ADMIN_TOKEN
  if (!token) return null
  try {
    const response = await fetch(`${base.replace(/\/$/, '')}/admin/status`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(2500),
    })
    if (!response.ok) return null
    return (await response.json()) as AgentStatus
  } catch {
    return null
  }
}

function unavailable() {
  return (
    <section style={card}>
      <div style={heading}>Assistant status</div>
      <p style={muted}>
        Agent status is unavailable. Check AGENT_URL and ADMIN_TOKEN, or whether the agent is
        running.
      </p>
    </section>
  )
}

function summarize(status: AgentStatus) {
  return {
    provider: status.provider?.provider ?? 'unknown',
    model: status.provider?.model ?? 'unknown',
    cost: Number(status.usage?.cost_php ?? 0).toFixed(2),
    budget: Number(status.budget_usd ?? 0).toFixed(2),
    safety: status.safety ?? 'none',
    checkpoint: status.checkpoint ?? 'memory',
    tracing: status.observability?.tracing ? 'on' : 'off',
    sentry: status.observability?.sentry ? 'on' : 'off',
    killSwitch: Boolean(status.kill_switch),
  }
}

export default async function AgentStatus() {
  const status = await fetchStatus()
  if (!status) return unavailable()
  const view = summarize(status)

  return (
    <section style={card}>
      <div style={heading}>Assistant status</div>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px' }}>
        <span>
          {view.provider} · {view.model}
        </span>
        <strong style={{ color: view.killSwitch ? 'var(--theme-error-500)' : undefined }}>
          {view.killSwitch ? 'kill switch on' : 'available'}
        </strong>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '8px' }}>
        <span>Today</span>
        <strong>PHP {view.cost} / PHP {view.budget}</strong>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '8px' }}>
        <span>Safety / checkpoint</span>
        <strong>{view.safety} / {view.checkpoint}</strong>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '8px' }}>
        <span>Langfuse / Sentry</span>
        <strong>{view.tracing} / {view.sentry}</strong>
      </div>
    </section>
  )
}
