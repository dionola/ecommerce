// Pure shop-config -> IaC-input generation for the v3 creation portal.
// The portal (index.html) is a thin form over this module; tests import it
// directly. Secrets are NEVER part of the shop config: generated outputs
// contain parameter *names* and checklists, and owners paste keys into the
// target dashboard/secret store themselves.

export const PLATFORMS = ['web', 'messenger', 'instagram']
export const PLANNED_PLATFORMS = ['whatsapp']

export const DEFAULT_SHOP_CONFIG = {
  shopName: 'My Shop',
  adminEmail: '',
  hostingTrack: 'startup',
  domainMode: 'subdomain',
  customDomain: '',
  features: {
    payments: ['cod'],
    delivery: 'flat',
    accounts: 'guest',
    email: 'none',
    reviews: true,
    promos: true,
  },
  chatbot: {
    enabled: false,
    channels: { web: true, messenger: false, instagram: false, whatsapp: false },
    turnstile: false,
    llmProvider: 'openai',
    dailyBudgetUsd: 1,
  },
}

const PAYMENT_METHODS = ['cod', 'paymongo', 'stripe']

export function validateShopConfig(config) {
  const errors = []
  const warnings = []
  const { features, chatbot } = config

  if (config.adminEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(config.adminEmail)) {
    errors.push('Admin email looks incomplete — check for typos (or leave it blank).')
  }
  if (config.domainMode === 'custom') {
    const domain = String(config.customDomain || '').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '')
    if (!domain) {
      errors.push('You chose your own domain but did not enter it. Add it (like shop.example.com) or pick the free subdomain option.')
    } else if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(domain)) {
      errors.push(`"${domain}" does not look like a domain name. Use something like shop.example.com.`)
    }
  }

  if (!features.payments?.length) errors.push('Choose at least one payment method (COD is the simplest).')
  for (const method of features.payments ?? []) {
    if (!PAYMENT_METHODS.includes(method)) errors.push(`Unknown payment method: ${method}`)
  }
  if (features.payments?.includes('paymongo')) {
    warnings.push('PayMongo: you will paste the live/test keys and webhook secret into the CMS dashboard after deploy.')
  }
  if (features.delivery === 'lalamove') {
    warnings.push('Lalamove: you will paste the API key/secret into the CMS dashboard after deploy.')
  }
  if (features.accounts === 'google') {
    warnings.push('Google sign-in: create an OAuth web client in Google Cloud Console and allow your store domain as a JavaScript origin.')
  }

  if (config.hostingTrack && !['startup', 'aws', 'selfhosted'].includes(config.hostingTrack)) {
    errors.push(`Unknown hosting track: ${config.hostingTrack}`)
  }
  if (config.hostingTrack === 'startup' && chatbot.llmProvider === 'bedrock') {
    errors.push('Bedrock is the AWS track provider. On the Startup track, pick the OpenAI-compatible key (or switch the hosting track to AWS).')
  }
  if (config.hostingTrack === 'selfhosted' && chatbot.llmProvider === 'bedrock') {
    errors.push('Bedrock is the AWS track provider. On a self-hosted machine, pick the OpenAI-compatible key for the chatbot agent (or switch the hosting track to AWS).')
  }
  if (config.hostingTrack === 'aws' && chatbot.enabled && chatbot.llmProvider !== 'bedrock') {
    errors.push('The AWS chatbot runs on Strands + Bedrock. Pick AWS Bedrock as the AI model provider (no key to manage).')
  }

  if (!chatbot.enabled) {
    // The web channel defaults to true in the form; only warn when the owner
    // actually picked a connect-required platform while the chatbot is off.
    if (chatbot.channels.messenger || chatbot.channels.instagram || chatbot.channels.whatsapp) {
      warnings.push('Chatbot is off, so channel selections are ignored and no agent service will be deployed.')
    }
    return { errors, warnings }
  }

  if (chatbot.channels.whatsapp) {
    errors.push('WhatsApp chatbot is planned but not supported yet. Turn it off to deploy.')
  }
  const anyChannel = PLATFORMS.some((p) => chatbot.channels[p])
  if (!anyChannel) errors.push('Chatbot is on but no platform is selected. Pick the web widget, Messenger, or Instagram.')
  if (chatbot.channels.messenger || chatbot.channels.instagram) {
    // Meta secrets are connected post-deploy by design (never in this config).
    warnings.push('Messenger/Instagram: connect your Meta app in the checklist below (callback URL is generated after deploy).')
  }
  if (!(chatbot.dailyBudgetUsd > 0)) errors.push('Daily AI budget must be above zero.')
  if (chatbot.dailyBudgetUsd > 5) warnings.push('Daily AI budget above $5/day can add up: the chatbot stops for the day at the cap, it never blocks the store.')
  return { errors, warnings }
}

/** config.js content the IaC writes next to index.html for one static build. */
export function toRuntimeConfig(config, { cmsUrl = '', agentUrl = '' } = {}) {
  const body = {
    cmsUrl: cmsUrl || undefined,
    // AWS: explicit empty agentUrl selects the CMS-edge transport in the
    // storefront (Strands Lambda is IAM-invoked, never public). Other
    // tracks pass their agent URL here.
    agentUrl: !chatbotDeploys(config)
      ? undefined
      : config.hostingTrack === 'aws'
        ? ''
        : agentUrl || undefined,
    chatEnabled: chatbotDeploys(config),
    googleClientId: undefined,
  }
  return `window.__SHOP_CONFIG__ = ${JSON.stringify(body)}\n`
}

export function chatbotDeploys(config) {
  return Boolean(config.chatbot?.enabled)
}

export function metaDeploys(config) {
  return chatbotDeploys(config) && Boolean(config.chatbot?.channels?.messenger || config.chatbot?.channels?.instagram)
}

/** AWS CDK context / CloudFormation parameters (non-secret values only). */
export function toAwsParams(config) {
  return {
    chatEnabled: String(chatbotDeploys(config)),
    metaEnabled: String(metaDeploys(config)),
    // The AWS agent is Strands Agents on Lambda (Bedrock Converse) — never
    // the LangGraph service. CDK reads this context in infra/bin/app.ts.
    agentRuntime: 'strands',
    dailyAiBudgetUsd: String(config.chatbot?.dailyBudgetUsd ?? 1),
    budgetUsd: '10',
  }
}

export function toAwsLaunchStackUrl(config, templateUrl, region = 'ap-southeast-1') {
  const params = new URLSearchParams({ templateURL: templateUrl, stackName: 'my-shop' })
  for (const [key, value] of Object.entries(toAwsParams(config))) params.set(`param_${key}`, value)
  return `https://console.aws.amazon.com/cloudformation/home?region=${region}#/stacks/create/review?${params}`
}

/** Startup Stack OpenTofu variables file content (non-secret values only). */
export function toStartupTfvars(config) {
  const slug = String(config.shopName || 'my-shop')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'my-shop'
  const lines = [
    `shop_name             = "${slug}"`,
    `chatbot_enabled       = ${chatbotDeploys(config)}`,
    `meta_messenger        = ${metaDeploys(config) && Boolean(config.chatbot?.channels?.messenger)}`,
    `meta_instagram        = ${metaDeploys(config) && Boolean(config.chatbot?.channels?.instagram)}`,
    `turnstile_enabled     = ${chatbotDeploys(config) && Boolean(config.chatbot?.turnstile)}`,
    `daily_ai_budget_usd   = ${config.chatbot?.dailyBudgetUsd ?? 1}`,
    `custom_domain         = "${config.domainMode === 'custom' ? config.customDomain || '' : ''}"`,
  ]
  return `${lines.join('\n')}\n`
}

/**
 * Startup Stack outputs: Fly app names + secret *names* (values are set by
 * the GitHub Actions deploy workflow from the owner's own secrets and the
 * OpenTofu outputs — never by this portal). The agent app is null when the
 * chatbot is off (nothing to deploy).
 */
export function toStartupOutputs(config) {
  const slug = String(config.shopName || 'my-shop')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'my-shop'
  const cmsSecrets = ['DATABASE_URL', 'PAYLOAD_SECRET', 'CUSTOMER_SESSION_SECRET']
  if (config.features.accounts === 'google') cmsSecrets.push('GOOGLE_CLIENT_ID')
  if (config.features.payments.includes('paymongo')) cmsSecrets.push('PAYMONGO_SECRET_KEY', 'PAYMONGO_WEBHOOK_SECRET')
  if (config.features.payments.includes('stripe')) cmsSecrets.push('STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET')
  if (config.features.delivery === 'lalamove') cmsSecrets.push('LALAMOVE_APP_KEY', 'LALAMOVE_APP_SECRET')
  if (config.features.email === 'resend') cmsSecrets.push('RESEND_API_KEY', 'EMAIL_FROM')
  if (metaDeploys(config)) cmsSecrets.push('META_APP_SECRET', 'META_VERIFY_TOKEN', 'META_PAGE_ACCESS_TOKEN')
  const agentSecrets = chatbotDeploys(config)
    ? ['AGENT_SERVICE_TOKEN', 'AGENT_IDENTITY_SECRET', 'OPENAI_API_KEY', ...(config.chatbot?.turnstile ? ['TURNSTILE_SECRET'] : [])]
    : []
  return {
    cmsApp: `${slug}-cms`,
    agentApp: chatbotDeploys(config) ? `${slug}-agent` : null,
    clientProject: `${slug}-client`,
    cmsSecrets,
    agentSecrets,
    tfvars: toStartupTfvars(config),
  }
}

/**
 * Self-hosted `.env` for Docker Compose on the owner's own machine/server.
 * Placeholder values only — generated secrets must be replaced locally
 * (the guide shows `openssl rand -hex 32`); nothing secret leaves the
 * browser. The matching stack lives in deploy/self-hosted/.
 */
export function toSelfHostedEnv(config) {
  const chat = chatbotDeploys(config)
  const domain = config.domainMode === 'custom' && config.customDomain ? config.customDomain.replace(/^https?:\/\//, '') : 'YOUR_DOMAIN'
  const lines = [
    '# Self-hosted shop environment — generated by the creation portal.',
    '# Replace every CHANGE_ME locally (openssl rand -hex 32). Keep this file',
    '# private (chmod 600) and never commit it.',
    '',
    `SHOP_DOMAIN=${domain}`,
    `NEXT_PUBLIC_SERVER_URL=https://cms.${domain}`,
    `CLIENT_URL=https://shop.${domain}`,
    '',
    'POSTGRES_PASSWORD=CHANGE_ME_LONG_RANDOM',
    'PAYLOAD_SECRET=CHANGE_ME_RANDOM_32_HEX_CHARS',
    'CUSTOMER_SESSION_SECRET=CHANGE_ME_RANDOM_32_HEX_CHARS',
    '',
    '# Media: local volume by default. For R2/S3 set MEDIA_STORAGE=s3 and the S3_* keys.',
    'MEDIA_STORAGE=local',
    '',
    `CHAT_ENABLED=${chat}`,
  ]
  if (chat) {
    lines.push(
      'AGENT_SERVICE_TOKEN=CHANGE_ME_RANDOM_32_HEX_CHARS',
      'AGENT_IDENTITY_SECRET=CHANGE_ME_RANDOM_32_HEX_CHARS',
      'OPENAI_API_KEY=',
      `DAILY_AI_BUDGET_USD=${config.chatbot?.dailyBudgetUsd ?? 1}`,
      'USE_MOCK_LLM=false',
      'LLM_PROVIDER=openai',
    )
  }
  if (config.features.accounts === 'google') lines.push('GOOGLE_CLIENT_ID=')
  if (config.features.payments.includes('paymongo')) lines.push('PAYMENTS_MODE=live', 'PAYMONGO_SECRET_KEY=', 'PAYMONGO_WEBHOOK_SECRET=')
  if (config.features.payments.includes('stripe')) lines.push('STRIPE_SECRET_KEY=', 'STRIPE_WEBHOOK_SECRET=')
  if (config.features.delivery === 'lalamove') lines.push('LALAMOVE_APP_KEY=', 'LALAMOVE_APP_SECRET=')
  if (config.features.email === 'resend') lines.push('RESEND_API_KEY=', 'EMAIL_FROM=')
  if (metaDeploys(config)) lines.push('META_APP_SECRET=', 'META_VERIFY_TOKEN=', 'META_PAGE_ACCESS_TOKEN=')
  lines.push('')
  return `${lines.join('\n')}\n`
}

/** Self-hosted outputs: compose services/profiles for this manifest. */
export function toSelfHostedOutputs(config) {
  const chat = chatbotDeploys(config)
  return {
    services: chat ? ['postgres', 'cms', 'client', 'agent'] : ['postgres', 'cms', 'client'],
    composeProfiles: chat ? ['chatbot'] : [],
    env: toSelfHostedEnv(config),
    guide: 'docs/self-host/self-hosted.md',
  }
}

/** Human connect steps per enabled platform, shown in the portal. */
export function connectChecklist(config, { cmsUrl = 'https://<your-cms-domain>' } = {}) {
  if (!chatbotDeploys(config)) return []
  const items = []
  if (config.chatbot.channels.web) {
    items.push({
      platform: 'web',
      title: 'Website chat widget',
      steps: [
        'Nothing to connect: the widget appears on your store automatically.',
        ...(config.chatbot.turnstile
          ? ['Turnstile on: create a widget at dash.cloudflare.com (Turnstile), then paste the Site Key into the storefront config and the Secret Key into the agent service settings.']
          : ['Turnstile off: rate limits and the daily AI budget still protect the agent. You can add Turnstile later.']),
      ],
      fields: config.chatbot.turnstile ? ['Turnstile Site Key (storefront)', 'Turnstile Secret Key (agent)'] : [],
    })
  }
  const meta = { platform: 'meta', title: 'Messenger / Instagram (Meta)', steps: [], fields: [] }
  if (config.chatbot.channels.messenger || config.chatbot.channels.instagram) {
    meta.steps = [
      'Go to developers.facebook.com/apps > Create app > Business, and add the Messenger and/or Instagram products.',
      'In App settings > Basic, copy the App Secret (paste it into the CMS service settings after deploy).',
      'Generate any long random verify token yourself (for example 32 random hex characters) and paste it as META_VERIFY_TOKEN in the CMS settings.',
      `In Messenger > Settings > Webhooks (and the Instagram product), set the callback URL to ${cmsUrl}/api/webhooks/meta with that verify token, and subscribe to messages and messaging_postbacks. Click Verify and save.`,
      'In Messenger > Settings > Access Tokens, connect your Page and copy the Page Access Token into the CMS settings.',
      'Put your Page ID in Payload Admin > Store settings > Chatbot > Meta Page ID.',
      'Test: send a DM to the Page. It should appear in Admin > Support > Conversations with an automated reply (or a handoff).',
    ]
    meta.fields = ['META_APP_SECRET (CMS)', 'META_VERIFY_TOKEN (CMS)', 'META_PAGE_ACCESS_TOKEN (CMS)', 'Meta Page ID (Payload settings)']
    items.push(meta)
  }
  if (config.chatbot.channels.whatsapp) {
    items.push({ platform: 'whatsapp', title: 'WhatsApp', steps: ['Planned: not supported yet. It will be added as its own Meta channel later.'], fields: [] })
  }
  return items
}

/** Rough monthly bands per track. Estimates only; verify live list prices. */
export function estimateMonthlyUsd(config) {
  const chat = chatbotDeploys(config)
  return {
    startup: chat
      ? 'Neon + Cloudflare free tiers + Fly machines scale-to-zero (small usage bill) + AI usage capped by the daily budget'
      : 'Free tiers + Fly scale-to-zero storage only; no AI usage',
    selfhosted: chat
      ? 'Your machine/server + electricity only (Cloudflare Tunnel is free) + AI usage capped by the daily budget'
      : 'Your machine/server + electricity only; database runs locally, no per-service bills',
    aws: chat
      ? 'Lambda/S3/SQS usage + Bedrock tokens capped by the daily budget; no always-on database bill on the Neon path'
      : '$0-2 at idle (Lambda/S3 scale to zero; Aurora only if you choose it)',
  }
}
