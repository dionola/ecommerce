# AWS setup — your own AWS account (CDK IaC)

The big-cloud track: a versioned CloudFormation template (synthesized from
the CDK app in `infra/`) launched in **your** AWS account from the portal.
You own the account, the bill, and the data; the portal never sees your
credentials. Region defaults to **Asia Pacific (Singapore)**
(`ap-southeast-1`) for Philippines latency and Bedrock availability.

> **Honest status (12 December 2026):** `cdk synth` is verified for both
> modes — chatbot off synthesizes only the data + hosting stacks, on adds
> the Strands agent stack (incl. SQS event source), and the monthly budget
> alarm is always present. The CMS→Strands edge proxy and Meta consumer
> are implemented with unit tests (§4).
> **Not yet proven:** a real deploy, Payload on Amplify `WEB_COMPUTE`
> (bundle/cold-start spike), Bedrock model access in-region, and
> publishing the Launch Stack template + container images for customer
> accounts. Do not sell this track as turnkey until the spike list at the
> bottom is cleared.

## 1. What the stack creates

| Stack | Resources | Chatbot off |
|---|---|---|
| Data | VPC (no NAT), **Aurora Serverless v2** Postgres 17.5 (min 0 ACU, auto-pause) *or* external Neon (see §3), S3 media bucket, **monthly AWS Budget (default $10, alarm at 80%)** | Always created |
| Hosting | Amplify apps: storefront (static `WEB`) + CMS (`WEB_COMPUTE`, spike-gated), domains optional | Always created; `CHAT_ENABLED=false`, no agent URL |
| Agent | **Strands agent Lambda** (container from `agent-strands/`, Function URL with response streaming), SQS webhook queue + DLQ, Bedrock IAM role, optional Bedrock Guardrail, CloudWatch alarms | **Not synthesized at all** |

The AWS agent is intentionally **not** the LangGraph service: Strands +
Bedrock Converse, stateless (history loaded by the CMS edge), tools are
the same Payload internal APIs with the same contracts. CDK context
`agentRuntime` must be `strands` (synth fails loudly otherwise — the
portal always sends it).

## 2. Launching from the portal

1. Create/verify your AWS account: payment method attached, **MFA on the
   root user**, then switch to **Singapore**.
2. In the portal choose **AWS**, your features/chatbot options, and open
   the Launch Stack link while signed in. Parameters arrive prefilled
   (non-secret only): `chatEnabled`, `metaEnabled`, `agentRuntime=strands`,
   `dailyAiBudgetUsd`, `budgetUsd=10`.
3. Set the remaining parameters the console/CDK runbook asks for:
   `budgetEmail` (gets the 80% alarm), `bedrockModelId` (default
   `global.anthropic.claude-haiku-5-5` — confirm availability in your
   region), optional `bedrockGuardrailId`, custom-domain prefixes, and
   the SSM parameter *names* holding your secrets (next section).
4. Create the stack (both modes verified to synthesize; deploy =
   orchestrated CDK run by whoever drives it — see §5).

## 3. Database decision gate (read before creating the stack in anger)

The CDK data stack provisions Aurora publicly reachable on 5432 with TLS
and a generated secret, restricted by `databaseAllowedCidr`. The problem:
Lambda/Amplify egress IPs are not fixed, so a tight CIDR is not
configurable in the cheap design, and the synth default is a TEST-NET
placeholder (`203.0.113.0/24`) that must never ship.

- **Default for v3 shops: Neon** (same as the Startup Stack) — put the
  pooled Neon URI in the SSM parameter the CMS/agent read
  (`parameters.databaseUrl`), no VPC exposure, scale-to-zero pricing.
  Aurora resources then only create cost/storage you may not want —
  delete/skip the data stack's cluster consciously, or accept it.
- **Aurora path:** set a real `databaseAllowedCidr` to your CMS/agent
  egress range, or budget ~$32/mo for a NAT gateway. Do not use
  `0.0.0.0/0` for a shop holding orders/PII.

## 4. Secrets and the Strands edge (current wiring status)

Infra secrets follow the existing SSM-parameter pattern
(`infra/lib/agent-stack.ts`): create SecureString parameters first, pass
their *names* as CDK context `parameters`:

```json
{
  "databaseUrl": "/shop/database-url",
  "agentServiceToken": "/shop/agent-service-token",
  "agentIdentitySecret": "/shop/agent-identity-secret",
  "adminToken": "/shop/admin-token"
}
```

Provider keys (PayMongo, Meta, Resend/SES, LLM/Bedrock) are **not** stack
parameters for the portal to fill — paste them into SSM parameters or
Payload settings after deploy, per the connector checklist in the
[overview](README.md#5-where-secrets-live-never-in-the-portal-never-in-git)
and the Meta steps in [startup-stack.md §6](startup-stack.md#6-connecting-the-chatbot-platforms)
(the callback URL pattern is identical).

**Chatbot wiring — implemented, spike-gated.** The full path now exists
in code and unit tests:

- **Web:** the widget streams through the CMS edge endpoint
  `POST /api/store/agent-chat` (`cms/src/endpoints/agentChatEndpoint.ts`)
  when IaC writes an explicit empty `agentUrl` (`AGENT_VIA_CMS` in the
  client). The edge applies the LangGraph agent's entry guards
  (`CHAT_ENABLED` kill switch, per-IP/session rate limits, daily budget
  from reported token usage, Turnstile on new threads), loads history
  from Payload `conversations`, invokes the Strands Lambda via
  `InvokeWithResponseStream`, translates NDJSON events into the widget's
  SSE dialect, and saves the turn. CDK passes
  `STRANDS_AGENT_FUNCTION_NAME` + `WEBHOOK_QUEUE_URL` +
  `DAILY_AI_BUDGET_USD` into the CMS Amplify env automatically.
- **Messenger/Instagram:** the same Lambda consumes the webhook SQS
  queue via an event-source mapping (`app/meta_consumer.py`, partial
  batch failures). It replays `processMetaEvent` semantics over the
  Payload REST API as an admin user (SSM params `payloadAdminEmail` /
  `payloadAdminPassword` / `metaPageAccessToken`): dedupe, echo →
  human takeover, disabled-channel recording without auto-reply,
  in-process Strands reply, Meta Graph send.

Still owed before this is proven for a real shopper: an actual deploy
(the Lambda response-streaming writer API and Amplify `WEB_COMPUTE`
Payload remain spikes) and Bedrock model access enablement + first
real-model eval. The edge counters are shared-Postgres backed
(`agent.rate_limits` / `agent.ai_usage_daily`, same schema as the Python
abuse store — smoke-tested against a local Postgres; in-memory fallback
only when no `DATABASE_URL`), and the CMS compute runs under a scoped
runtime role (logs, media bucket, `lambda:InvokeFunction[Stream]` on the
Strands function, `sqs:SendMessage` on the webhook queue) instead of the
broad Amplify build role. `DATABASE_URL` reaches Amplify via an SSM
`{{resolve:ssm:…}}` reference when `parameters.databaseUrl` is set.

## 5. Deploy/update/teardown mechanics

- **Orchestrated deploy (maintainer):**
  `CDK_ACCOUNT=<acct> CDK_REGION=ap-southeast-1 pnpm --dir infra synth -c chatEnabled=true -c metaEnabled=true -c agentRuntime=strands`
  then deploy; Docker is required (Lambda container asset is built from
  `agent-strands/`).
- **Launch Stack (customer):** publish the synthesized template + assets
  to a versioned S3/ECR location and point the portal's `TEMPLATE_URL` at
  it. How container images reach the customer's account (prebuilt ECR
  images vs an in-stack CodeBuild stage building from their fork) is the
  open spike — the template URL in `portal/index.html` is a placeholder
  until then.
- **Amplify GitHub token:** create Secrets Manager secret
  `dionola/github-token` (or your context override) with a GitHub token
  allowed to read the shop repo; Amplify apps build storefront/CMS from it.
- **Update:** re-synthesize with a new context and update the stack;
  secrets in SSM are preserved. **Teardown:** export data, delete the
  stacks, confirm Cost Explorer is clean (Aurora storage/backups can
  linger if deletion protection/retention settings were changed).

## 6. Email on AWS

SES is the AWS-native choice (pay-per-send, domain verified via Route 53
DNS if your domain is there) — but a new AWS account starts in the SES
sandbox and needs a production-access request (one-time form in the SES
console; the portal checklist should link it). Resend works identically
to the Startup Stack and is the lower-friction toggle for most shops;
either way the key/SES identity is configured post-deploy, never by the
portal.

## Troubleshooting

| Symptom | Fix |
|---|---|
| Synth throws `Unsupported AWS agentRuntime` | Portal/manifest bug — use `agentRuntime=strands`. |
| Synth throws `metaEnabled requires chatEnabled` | Meta channels need the agent; enable both or neither. |
| Stack warns TEST-NET CIDR | Set a real `databaseAllowedCidr` or switch to Neon (§3). Never ship the placeholder. |
| Chat widget shows but errors | Check `STRANDS_AGENT_FUNCTION_NAME` reached the CMS Amplify env, the Strands Lambda logs (CloudWatch, 14-day retention), and `CHAT_ENABLED`; edge invoke failures surface as the SSE “temporarily unavailable” frame. |
| Bedrock "access denied/model not found" | Enable the model/inference profile in the Bedrock console for `ap-southeast-1`; confirm `bedrockModelId`. |
| Surprise bill | The budget alarm (80% email) is in the data stack — check `budgetEmail` was set; Aurora paused compute still bills storage/I-O. |

## Still owed before calling AWS turnkey

Real deploy + smoke test · Payload-on-Amplify/Lambda spike · Strands
response-streaming writer verification on the real runtime · published
Launch Stack template/images · Meta/PayMongo/Lalamove sandbox runs ·
first real-model eval with the daily cap.
