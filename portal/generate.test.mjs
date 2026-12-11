import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  DEFAULT_SHOP_CONFIG,
  chatbotDeploys,
  connectChecklist,
  metaDeploys,
  toAwsLaunchStackUrl,
  toAwsParams,
  toRuntimeConfig,
  toSelfHostedEnv,
  toSelfHostedOutputs,
  toStartupOutputs,
  toStartupTfvars,
  validateShopConfig,
} from './generate.mjs'

const cloneConfig = () => structuredClone(DEFAULT_SHOP_CONFIG)

describe('v3 portal defaults (chatbot off)', () => {
  it('defaults to no chatbot and no agent deployment', () => {
    const config = cloneConfig()
    assert.equal(chatbotDeploys(config), false)
    assert.equal(metaDeploys(config), false)
    const runtime = toRuntimeConfig(config, { cmsUrl: 'https://cms.example.com' })
    assert.match(runtime, /"chatEnabled":false/)
    assert.doesNotMatch(runtime, /agentUrl/)
  })

  it('warns that channel picks are ignored while the chatbot is off', () => {
    const config = cloneConfig()
    config.chatbot.channels.messenger = true
    const { errors, warnings } = validateShopConfig(config)
    assert.deepEqual(errors, [])
    assert.ok(warnings.some((w) => w.includes('Chatbot is off')))
  })
})

describe('chatbot on', () => {
  it('requires at least one platform', () => {
    const config = cloneConfig()
    config.chatbot.enabled = true
    config.chatbot.channels.web = false
    const { errors } = validateShopConfig(config)
    assert.ok(errors.some((e) => e.includes('no platform is selected')))
  })

  it('rejects WhatsApp until it is supported', () => {
    const config = cloneConfig()
    config.chatbot.enabled = true
    config.chatbot.channels.whatsapp = true
    const { errors } = validateShopConfig(config)
    assert.ok(errors.some((e) => e.includes('WhatsApp')))
  })

  it('deploys the agent and Meta queue only when requested', () => {
    const config = cloneConfig()
    config.chatbot.enabled = true
    config.chatbot.channels.messenger = true
    assert.equal(chatbotDeploys(config), true)
    assert.equal(metaDeploys(config), true)
    const runtime = toRuntimeConfig(config, { agentUrl: 'https://agent.example.com/' })
    assert.match(runtime, /"chatEnabled":true/)
    assert.match(runtime, /agent\.example\.com/)
  })

  it('checklist covers web and Meta connect steps without embedding secrets', () => {
    const config = cloneConfig()
    config.chatbot.enabled = true
    config.chatbot.channels.messenger = true
    const items = connectChecklist(config, { cmsUrl: 'https://cms.example.com' })
    const text = JSON.stringify(items)
    assert.match(text, /api\/webhooks\/meta/)
    assert.match(text, /META_APP_SECRET/)
    assert.doesNotMatch(text, /sk-/)
  })
})

describe('IaC outputs', () => {
  it('AWS launch URL carries non-secret params only', () => {
    const config = cloneConfig()
    const url = toAwsLaunchStackUrl(config, 'https://example.com/template.yaml')
    assert.match(url, /param_chatEnabled=false/)
    assert.match(url, /param_metaEnabled=false/)
    assert.doesNotMatch(url, /SECRET|PASSWORD|TOKEN/)
  })

  it('Startup tfvars mirror the chatbot toggle', () => {
    assert.match(toStartupTfvars(cloneConfig()), /chatbot_enabled\s+= false/)
    const on = cloneConfig()
    on.chatbot.enabled = true
    on.chatbot.channels.messenger = true
    const tfvars = toStartupTfvars(on)
    assert.match(tfvars, /chatbot_enabled\s+= true/)
    assert.match(tfvars, /meta_messenger\s+= true/)
  })

  it('Startup agent app exists only when the chatbot is on', () => {
    const off = toStartupOutputs(cloneConfig())
    assert.equal(off.agentApp, null)
    assert.deepEqual(off.agentSecrets, [])
    const onConfig = cloneConfig()
    onConfig.chatbot.enabled = true
    const on = toStartupOutputs(onConfig)
    assert.match(on.agentApp, /-agent$/)
    assert.ok(on.agentSecrets.includes('OPENAI_API_KEY'))
    assert.ok(on.cmsSecrets.includes('DATABASE_URL'))
  })

  it('AWS runtime config selects the CMS edge transport (empty agentUrl)', () => {
    const on = cloneConfig()
    on.hostingTrack = 'aws'
    on.chatbot.enabled = true
    assert.match(toRuntimeConfig(on), /"agentUrl":""/)
    const startup = cloneConfig()
    startup.chatbot.enabled = true
    assert.match(
      toRuntimeConfig(startup, { agentUrl: 'https://agent.example.com' }),
      /agent\.example\.com/,
    )
  })

  it('AWS params select the Strands runtime, never LangGraph', () => {
    assert.equal(toAwsParams(cloneConfig()).agentRuntime, 'strands')
  })

  it('self-hosted outputs include the agent only when the chatbot is on', () => {
    const off = toSelfHostedOutputs(cloneConfig())
    assert.deepEqual(off.services, ['postgres', 'cms', 'client'])
    assert.deepEqual(off.composeProfiles, [])
    assert.match(off.env, /CHAT_ENABLED=false/)
    assert.doesNotMatch(off.env, /OPENAI_API_KEY/)

    const on = cloneConfig()
    on.hostingTrack = 'selfhosted'
    on.chatbot.enabled = true
    on.domainMode = 'custom'
    on.customDomain = 'shop.example.com'
    const onOut = toSelfHostedOutputs(on)
    assert.ok(onOut.services.includes('agent'))
    assert.deepEqual(onOut.composeProfiles, ['chatbot'])
    assert.match(onOut.env, /CHAT_ENABLED=true/)
    assert.match(onOut.env, /cms\.shop\.example\.com/)
    assert.match(toSelfHostedEnv(on), /OPENAI_API_KEY=/)
  })

  it('rejects Bedrock for self-hosted and unknown tracks', () => {
    const selfBedrock = cloneConfig()
    selfBedrock.hostingTrack = 'selfhosted'
    selfBedrock.chatbot.enabled = true
    selfBedrock.chatbot.llmProvider = 'bedrock'
    assert.ok(validateShopConfig(selfBedrock).errors.some((e) => e.includes('self-hosted machine')))
    const bogus = cloneConfig()
    bogus.hostingTrack = 'moon'
    assert.ok(validateShopConfig(bogus).errors.some((e) => e.includes('Unknown hosting track')))
  })

  it('validates custom domain and admin email', () => {
    const noDomain = cloneConfig()
    noDomain.domainMode = 'custom'
    assert.ok(validateShopConfig(noDomain).errors.some((e) => e.includes('did not enter it')))
    const badDomain = cloneConfig()
    badDomain.domainMode = 'custom'
    badDomain.customDomain = 'not a domain'
    assert.ok(validateShopConfig(badDomain).errors.some((e) => e.includes('does not look like a domain')))
    const badEmail = cloneConfig()
    badEmail.adminEmail = 'owner@'
    assert.ok(validateShopConfig(badEmail).errors.some((e) => e.includes('Admin email')))
    const good = cloneConfig()
    good.domainMode = 'custom'
    good.customDomain = 'https://shop.example.com/path'
    good.adminEmail = 'owner@example.com'
    assert.deepEqual(validateShopConfig(good).errors, [])
  })

  it('rejects mismatched LLM provider for the chosen track', () => {
    const startupBedrock = cloneConfig()
    startupBedrock.chatbot.enabled = true
    startupBedrock.chatbot.llmProvider = 'bedrock'
    assert.ok(validateShopConfig(startupBedrock).errors.some((e) => e.includes('Bedrock is the AWS track')))
    const awsOpenAi = cloneConfig()
    awsOpenAi.hostingTrack = 'aws'
    awsOpenAi.chatbot.enabled = true
    assert.ok(validateShopConfig(awsOpenAi).errors.some((e) => e.includes('Strands + Bedrock')))
  })
})
