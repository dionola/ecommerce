import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
  delete window.__SHOP_CONFIG__
})

async function load() {
  vi.resetModules()
  return import('./runtimeConfig')
}

describe('runtimeConfig', () => {
  it('uses injected per-shop config over defaults', async () => {
    window.__SHOP_CONFIG__ = {
      cmsUrl: 'https://cms.example.com/',
      agentUrl: 'https://agent.example.com/',
      chatEnabled: false,
    }
    const runtime = await load()
    expect(runtime.CMS_RUNTIME_URL).toBe('https://cms.example.com')
    expect(runtime.AGENT_RUNTIME_URL).toBe('https://agent.example.com')
    expect(runtime.isChatEnabled()).toBe(false)
  })

  it('falls back to localhost defaults with no injected config', async () => {
    const runtime = await load()
    expect(runtime.CMS_RUNTIME_URL).toBe('http://localhost:3000')
    expect(runtime.AGENT_RUNTIME_URL).toBe('http://localhost:8002')
    // Legacy local-dev behaviour: chat widget available when nothing is set.
    expect(runtime.isChatEnabled()).toBe(true)
  })

  it('explicit empty agentUrl selects the CMS edge transport (AWS)', async () => {
    window.__SHOP_CONFIG__ = { chatEnabled: true, agentUrl: '' }
    const runtime = await load()
    expect(runtime.AGENT_VIA_CMS).toBe(true)
  })

  it('direct agent transport by default and with an agent URL', async () => {
    const runtime = await load()
    expect(runtime.AGENT_VIA_CMS).toBe(false)
    window.__SHOP_CONFIG__ = { chatEnabled: true, agentUrl: 'https://agent.example.com' }
    const again = await load()
    expect(again.AGENT_VIA_CMS).toBe(false)
  })

  it('explicit injected chatEnabled=true wins over defaults', async () => {
    window.__SHOP_CONFIG__ = { chatEnabled: true }
    const runtime = await load()
    expect(runtime.isChatEnabled()).toBe(true)
  })
})
