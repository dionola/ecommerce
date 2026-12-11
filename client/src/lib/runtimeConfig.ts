// Per-shop runtime configuration, written by IaC next to index.html as
// /config.js (`window.__SHOP_CONFIG__ = {...}`). One static build serves every
// shop; toggling features (e.g. the chatbot) is a config.js rewrite, not a
// rebuild. Empty/missing values fall back to build-time VITE_* env for local
// development, so existing local workflows are unchanged.

export interface ShopRuntimeConfig {
  cmsUrl?: string
  agentUrl?: string
  chatEnabled?: boolean
  turnstileSiteKey?: string
  googleClientId?: string
}

declare global {
  interface Window {
    __SHOP_CONFIG__?: ShopRuntimeConfig
  }
}

function trimSlash(value: string | undefined): string | undefined {
  const trimmed = value?.trim().replace(/\/$/, '')
  return trimmed || undefined
}

function injected(): ShopRuntimeConfig {
  if (typeof window === 'undefined') return {}
  return window.__SHOP_CONFIG__ ?? {}
}

const config = injected()

export const CMS_RUNTIME_URL =
  trimSlash(config.cmsUrl) ||
  trimSlash(import.meta.env.VITE_CMS_URL as string | undefined) ||
  'http://localhost:3000'

export const AGENT_RUNTIME_URL =
  trimSlash(config.agentUrl) ||
  trimSlash(import.meta.env.VITE_AGENT_URL as string | undefined) ||
  'http://localhost:8002'

/**
 * AWS profile: the Strands Lambda has no public URL — IaC writes an
 * explicit empty agentUrl and the widget streams through the CMS edge
 * (`POST /api/store/agent-chat`) instead. Unset everywhere else keeps the
 * direct-to-agent transport (Startup Stack, self-hosted, local dev).
 */
export const AGENT_VIA_CMS =
  (config.agentUrl !== undefined && config.agentUrl.trim() === '') ||
  import.meta.env.VITE_AGENT_URL === ''

export const TURNSTILE_SITE_KEY =
  trimSlash(config.turnstileSiteKey) ||
  trimSlash(import.meta.env.VITE_TURNSTILE_SITE_KEY as string | undefined)

export const GOOGLE_CLIENT_ID =
  trimSlash(config.googleClientId) ||
  trimSlash(import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined)

/**
 * Dynamic variant for call-time resolution (the Google button reads this when
 * clicked, and tests stub env after import). Injected config is re-read from
 * window each call; config.js loads before the bundle in real deployments.
 */
export function resolveGoogleClientId(): string | undefined {
  return (
    trimSlash(injected().googleClientId) ||
    trimSlash(import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined)
  )
}

/**
 * Chatbot visibility. Explicit per-shop config wins, then VITE_CHAT_ENABLED,
 * then legacy behaviour (enabled) so local dev/evals are unchanged. IaC for
 * v3 shops always writes an explicit boolean — false means the widget is not
 * rendered and no agent service is deployed.
 */
export function isChatEnabled(): boolean {
  if (typeof config.chatEnabled === 'boolean') return config.chatEnabled
  const flag = import.meta.env.VITE_CHAT_ENABLED as string | undefined
  if (flag === 'false') return false
  if (flag === 'true') return true
  return true
}
