import * as cdk from 'aws-cdk-lib'
import { AgentStack } from '../lib/agent-stack.js'

const app = new cdk.App()
const profile = app.node.tryGetContext('profile') ?? 'aws-serverless'
const clientUrl =
  app.node.tryGetContext('clientUrl') ?? 'https://shop.tindahan.ph'
const cmsUrl = app.node.tryGetContext('cmsUrl') ?? 'https://cms.tindahan.ph'

new AgentStack(app, `TindahanAgent-${profile}`, {
  clientUrl,
  cmsUrl,
  env: {
    account: process.env.CDK_ACCOUNT,
    region: process.env.CDK_REGION ?? 'ap-southeast-1',
  },
  description: 'Streaming LangGraph agent and media bucket for Tindahan',
})
