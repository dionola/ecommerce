import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as cdk from 'aws-cdk-lib'
import * as budgets from 'aws-cdk-lib/aws-budgets'
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch'
import * as iam from 'aws-cdk-lib/aws-iam'
import * as lambda from 'aws-cdk-lib/aws-lambda'
import * as logs from 'aws-cdk-lib/aws-logs'
import * as s3 from 'aws-cdk-lib/aws-s3'
import * as sqs from 'aws-cdk-lib/aws-sqs'
import * as ssm from 'aws-cdk-lib/aws-ssm'
import type { Construct } from 'constructs'

const dirname = path.dirname(fileURLToPath(import.meta.url))

type ParameterNames = {
  databaseUrl?: string
  adminToken?: string
  agentServiceToken?: string
  agentIdentitySecret?: string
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
  dailyAiBudgetUsd?: number
  budgetUsd?: number
  budgetEmail?: string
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
  public readonly mediaBucket: s3.Bucket
  public readonly webhookQueue: sqs.Queue

  constructor(scope: Construct, id: string, props: AgentStackProps) {
    super(scope, id, props)

    const media = new s3.Bucket(this, 'Media', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      cors: [
        {
          allowedMethods: [s3.HttpMethods.GET, s3.HttpMethods.PUT, s3.HttpMethods.POST],
          allowedOrigins: [props.clientUrl],
          allowedHeaders: ['*'],
        },
      ],
    })

    const deadLetter = new sqs.Queue(this, 'WebhookDlq', {
      retentionPeriod: cdk.Duration.days(14),
    })
    const webhookQueue = new sqs.Queue(this, 'WebhookQueue', {
      visibilityTimeout: cdk.Duration.seconds(120),
      deadLetterQueue: { queue: deadLetter, maxReceiveCount: 5 },
    })

    const names = props.parameterNames ?? {}
    const modelId = props.bedrockModelId ?? 'global.anthropic.claude-haiku-5-5'
    const environment: Record<string, string> = {
      CMS_URL: props.cmsUrl,
      CLIENT_URL: props.clientUrl,
      USE_MOCK_LLM: 'false',
      LLM_PROVIDER: 'bedrock',
      BEDROCK_MODEL_ID: modelId,
      AWS_LWA_INVOKE_MODE: 'response_stream',
      AWS_LWA_READINESS_CHECK_PATH: '/health',
      APP_ENV: 'aws',
      APP_VERSION: '0.3.0',
      DAILY_AI_BUDGET_USD: String(props.dailyAiBudgetUsd ?? 1),
      SAFETY_PROVIDER: props.bedrockGuardrailId ? 'bedrock' : 'none',
    }
    const databaseUrl = parameter(this, names.databaseUrl)
    if (databaseUrl) {
      environment.CHECKPOINT_DATABASE_URL = databaseUrl
      environment.ABUSE_DATABASE_URL = databaseUrl
    }
    const secretParameters: Array<[string, string | undefined]> = [
      ['ADMIN_TOKEN', names.adminToken],
      ['AGENT_SERVICE_TOKEN', names.agentServiceToken],
      ['AGENT_IDENTITY_SECRET', names.agentIdentitySecret],
      ['TURNSTILE_SECRET', names.turnstileSecret],
      ['EVAL_DEBUG_TOKEN', names.evalDebugToken],
      ['SENTRY_DSN', names.sentryDsn],
      ['LANGFUSE_PUBLIC_KEY', names.langfusePublicKey],
      ['LANGFUSE_SECRET_KEY', names.langfuseSecretKey],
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
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    })
    const agent = new lambda.DockerImageFunction(this, 'Agent', {
      code: lambda.DockerImageCode.fromImageAsset(path.join(dirname, '../../agent')),
      memorySize: 1024,
      timeout: cdk.Duration.seconds(60),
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

    const url = agent.addFunctionUrl({
      authType: lambda.FunctionUrlAuthType.NONE,
      invokeMode: lambda.InvokeMode.RESPONSE_STREAM,
      cors: {
        allowedOrigins: [props.clientUrl],
        allowedMethods: [lambda.HttpMethod.ALL],
        allowedHeaders: ['*'],
      },
    })
    this.url = url
    this.mediaBucket = media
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

    if (props.budgetUsd) {
      new budgets.CfnBudget(this, 'MonthlyBudget', {
        budget: {
          budgetName: 'dionola-monthly',
          budgetType: 'COST',
          timeUnit: 'MONTHLY',
          budgetLimit: { amount: props.budgetUsd, unit: 'USD' },
        },
        notificationsWithSubscribers: props.budgetEmail
          ? [
              {
                notification: {
                  comparisonOperator: 'GREATER_THAN',
                  notificationType: 'ACTUAL',
                  threshold: 80,
                  thresholdType: 'PERCENTAGE',
                },
                subscribers: [
                  { address: props.budgetEmail, subscriptionType: 'EMAIL' },
                ],
              },
            ]
          : undefined,
      })
    }

    new cdk.CfnOutput(this, 'AgentUrl', { value: url.url })
    new cdk.CfnOutput(this, 'MediaBucket', { value: media.bucketName })
    new cdk.CfnOutput(this, 'WebhookQueueUrl', { value: webhookQueue.queueUrl })
    new cdk.CfnOutput(this, 'AgentRoleArn', { value: agent.role!.roleArn })
  }
}
