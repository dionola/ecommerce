import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as cdk from 'aws-cdk-lib'
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch'
import * as iam from 'aws-cdk-lib/aws-iam'
import * as lambda from 'aws-cdk-lib/aws-lambda'
import * as lambdaEventSources from 'aws-cdk-lib/aws-lambda-event-sources'
import * as logs from 'aws-cdk-lib/aws-logs'
import * as sqs from 'aws-cdk-lib/aws-sqs'
import * as ssm from 'aws-cdk-lib/aws-ssm'
import type { Construct } from 'constructs'

const dirname = path.dirname(fileURLToPath(import.meta.url))

type ParameterNames = {
  databaseUrl?: string
  adminToken?: string
  agentServiceToken?: string
  agentIdentitySecret?: string
  metaPageAccessToken?: string
  payloadAdminEmail?: string
  payloadAdminPassword?: string
  turnstileSecret?: string
  evalDebugToken?: string
  sentryDsn?: string
  langfusePublicKey?: string
  langfuseSecretKey?: string
}

type AgentStackProps = cdk.StackProps & {
  clientUrl: string
  cmsUrl: string
  bedrockModelId?: string
  bedrockGuardrailId?: string
  bedrockGuardrailVersion?: string
  parameterNames?: ParameterNames
  reservedConcurrency?: number
}

function parameter(
  scope: Construct,
  name: string | undefined,
): string | undefined {
  return name ? ssm.StringParameter.valueForStringParameter(scope, name) : undefined
}

export class AgentStack extends cdk.Stack {
  public readonly url: lambda.FunctionUrl
  public readonly functionArn: string
  public readonly webhookQueue: sqs.Queue

  constructor(scope: Construct, id: string, props: AgentStackProps) {
    super(scope, id, props)

    // Media lives in DataStack (always deployed); this stack exists only
    // when the shop enabled the chatbot/Meta channels (see bin/app.ts).

    const deadLetter = new sqs.Queue(this, 'WebhookDlq', {
      retentionPeriod: cdk.Duration.days(14),
    })
    const webhookQueue = new sqs.Queue(this, 'WebhookQueue', {
      visibilityTimeout: cdk.Duration.seconds(120),
      deadLetterQueue: { queue: deadLetter, maxReceiveCount: 5 },
    })

    const names = props.parameterNames ?? {}
    const modelId = props.bedrockModelId ?? 'global.anthropic.claude-haiku-5-5'
    // Strands agent (agent-strands/): stateless — conversation history is
    // loaded by the CMS edge, abuse/budget enforcement lives at the edge,
    // and there is no LangGraph/FastAPI/checkpointer on this profile.
    const environment: Record<string, string> = {
      CMS_URL: props.cmsUrl,
      CLIENT_URL: props.clientUrl,
      CHAT_ENABLED: 'true',
      BEDROCK_MODEL_ID: modelId,
      STRANDS_USE_MOCK: 'false',
    }
    const secretParameters: Array<[string, string | undefined]> = [
      ['AGENT_SERVICE_TOKEN', names.agentServiceToken],
      ['AGENT_IDENTITY_SECRET', names.agentIdentitySecret],
      // Meta SQS consumer (same Lambda, SQS event source below) replays
      // processMetaEvent semantics over the Payload REST API.
      ['META_PAGE_ACCESS_TOKEN', names.metaPageAccessToken],
      ['PAYLOAD_ADMIN_EMAIL', names.payloadAdminEmail],
      ['PAYLOAD_ADMIN_PASSWORD', names.payloadAdminPassword],
    ]
    for (const [key, parameterName] of secretParameters) {
      const value = parameter(this, parameterName)
      if (value) environment[key] = value
    }
    if (props.bedrockGuardrailId) {
      environment.BEDROCK_GUARDRAIL_ID = props.bedrockGuardrailId
      environment.BEDROCK_GUARDRAIL_VERSION =
        props.bedrockGuardrailVersion ?? 'DRAFT'
    }

    const agentLogs = new logs.LogGroup(this, 'AgentLogs', {
      retention: logs.RetentionDays.TWO_WEEKS,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    })
    const agent = new lambda.DockerImageFunction(this, 'Agent', {
      code: lambda.DockerImageCode.fromImageAsset(path.join(dirname, '../../agent-strands'), {
        exclude: ['.venv', 'tests', '**/__pycache__'],
      }),
      memorySize: 1024,
      // 180s: web turns are seconds, but an SQS batch of 10 Meta messages
      // runs the agent sequentially in the same function.
      timeout: cdk.Duration.seconds(180),
      architecture: lambda.Architecture.X86_64,
      reservedConcurrentExecutions: props.reservedConcurrency ?? 20,
      environment,
      logGroup: agentLogs,
    })
    agent.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
        resources: [
          `arn:aws:bedrock:${this.region}::foundation-model/*`,
          `arn:aws:bedrock:${this.region}:${this.account}:inference-profile/*`,
        ],
      }),
    )
    if (props.bedrockGuardrailId) {
      agent.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ['bedrock:ApplyGuardrail', 'bedrock:GetGuardrail'],
          resources: [`arn:aws:bedrock:${this.region}:${this.account}:guardrail/*`],
        }),
      )
    }
    webhookQueue.grantSendMessages(agent)
    // Meta webhook consumer: same function, SQS records dispatch to
    // app/meta_consumer.py in the handler. Partial batch reporting lets
    // one bad message retry without blocking the rest.
    agent.addEventSource(
      new lambdaEventSources.SqsEventSource(webhookQueue, {
        batchSize: 10,
        reportBatchItemFailures: true,
      }),
    )

    // IAM auth only: the public entry is the CMS edge, which invokes this
    // function with its runtime role. A public URL here would let anyone
    // burn Bedrock spend bypassing the edge's rate/budget guards.
    const url = agent.addFunctionUrl({
      authType: lambda.FunctionUrlAuthType.AWS_IAM,
      invokeMode: lambda.InvokeMode.RESPONSE_STREAM,
      cors: {
        allowedOrigins: [props.clientUrl],
        allowedMethods: [lambda.HttpMethod.ALL],
        allowedHeaders: ['*'],
      },
    })
    this.url = url
    this.functionArn = agent.functionArn
    this.webhookQueue = webhookQueue

    new cloudwatch.Alarm(this, 'AgentErrors', {
      metric: agent.metricErrors({ period: cdk.Duration.minutes(5) }),
      threshold: 5,
      evaluationPeriods: 2,
      alarmDescription: 'Agent Lambda errors',
    })
    new cloudwatch.Alarm(this, 'AgentThrottles', {
      metric: agent.metricThrottles({ period: cdk.Duration.minutes(5) }),
      threshold: 5,
      evaluationPeriods: 2,
      alarmDescription: 'Agent Lambda throttles',
    })
    new cloudwatch.Alarm(this, 'AgentDuration', {
      metric: agent.metricDuration({
        period: cdk.Duration.minutes(5),
        statistic: 'p95',
      }),
      threshold: 20_000,
      evaluationPeriods: 2,
      alarmDescription: 'Agent Lambda p95 duration above 20 seconds',
    })
    new cloudwatch.Alarm(this, 'DlqDepth', {
      metric: deadLetter.metricApproximateNumberOfMessagesVisible(),
      threshold: 1,
      evaluationPeriods: 1,
      alarmDescription: 'Webhook DLQ has a message',
    })

    // The monthly AWS Budget lives in DataStack: it must exist even when
    // the chatbot is off and this stack is not synthesized at all.

    new cdk.CfnOutput(this, 'AgentUrl', { value: url.url })
    new cdk.CfnOutput(this, 'WebhookQueueUrl', { value: webhookQueue.queueUrl })
    new cdk.CfnOutput(this, 'AgentRoleArn', { value: agent.role!.roleArn })
  }
}
