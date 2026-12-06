#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib'
import { AgentStack } from '../lib/agent-stack.js'
import { DataStack } from '../lib/data-stack.js'
import { HostingStack } from '../lib/hosting-stack.js'

const app = new cdk.App()
const profile = app.node.tryGetContext('profile') ?? 'aws-serverless'
const clientUrl =
  app.node.tryGetContext('clientUrl') ?? 'https://ecommerce.dionola.com'
const cmsUrl = app.node.tryGetContext('cmsUrl') ?? 'https://cms.dionola.com'
const env = {
  account: process.env.CDK_ACCOUNT,
  region: process.env.CDK_REGION ?? 'ap-southeast-1',
}
if (!env.account) {
  throw new Error('CDK_ACCOUNT is required for synthesis and deploy')
}
app.node.setContext(
  `availability-zones:account=${env.account}:region=${env.region}`,
  [`${env.region}a`, `${env.region}b`],
)

const agent = new AgentStack(app, `DionolaAgent-${profile}`, {
  clientUrl,
  cmsUrl,
  env,
  bedrockModelId:
    app.node.tryGetContext('bedrockModelId') ?? 'global.anthropic.claude-haiku-5-5',
  bedrockGuardrailId: app.node.tryGetContext('bedrockGuardrailId'),
  bedrockGuardrailVersion:
    app.node.tryGetContext('bedrockGuardrailVersion') ?? 'DRAFT',
  parameterNames: app.node.tryGetContext('parameters') ?? {},
  dailyAiBudgetUsd: Number(app.node.tryGetContext('dailyAiBudgetUsd') ?? 1),
  budgetUsd: Number(app.node.tryGetContext('budgetUsd') ?? 10),
  budgetEmail: app.node.tryGetContext('budgetEmail'),
  reservedConcurrency: Number(app.node.tryGetContext('reservedConcurrency') ?? 20),
  description: 'Streaming LangGraph agent, media bucket and queue for dionola',
})

const data = new DataStack(app, `DionolaData-${profile}`, {
  env,
  allowedCidr: app.node.tryGetContext('databaseAllowedCidr') ?? '203.0.113.0/24',
  description: 'Aurora Serverless v2 PostgreSQL for dionola',
})

new HostingStack(app, `DionolaHosting-${profile}`, {
  env,
  clientUrl,
  cmsUrl,
  agentUrl: agent.url.url,
  mediaBucket: agent.mediaBucket.bucketName,
  githubOwner: app.node.tryGetContext('githubOwner') ?? 'dionola',
  githubRepo: app.node.tryGetContext('githubRepo') ?? 'ecommerce',
  githubTokenSecretName:
    app.node.tryGetContext('githubTokenSecretName') ?? 'dionola/github-token',
  clientBranch: app.node.tryGetContext('clientBranch') ?? 'v2',
  cmsBranch: app.node.tryGetContext('cmsBranch') ?? 'v2',
  hostedZoneName: app.node.tryGetContext('hostedZoneName'),
  clientDomainPrefix: app.node.tryGetContext('clientDomainPrefix'),
  cmsDomainPrefix: app.node.tryGetContext('cmsDomainPrefix'),
  description: 'Amplify Hosting for the dionola storefront and CMS',
})

// Surface the database endpoint/secret next to the other stacks.
void data
