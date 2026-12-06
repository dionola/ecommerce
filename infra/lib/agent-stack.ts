import * as path from 'node:path'
import * as cdk from 'aws-cdk-lib'
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch'
import * as lambda from 'aws-cdk-lib/aws-lambda'
import * as logs from 'aws-cdk-lib/aws-logs'
import * as s3 from 'aws-cdk-lib/aws-s3'
import * as sqs from 'aws-cdk-lib/aws-sqs'
import type { Construct } from 'constructs'

type AgentStackProps = cdk.StackProps & {
  clientUrl: string
  cmsUrl: string
}

export class AgentStack extends cdk.Stack {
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

    const agent = new lambda.DockerImageFunction(this, 'Agent', {
      code: lambda.DockerImageCode.fromImageAsset(path.join(__dirname, '../../agent')),
      memorySize: 1024,
      timeout: cdk.Duration.seconds(60),
      architecture: lambda.Architecture.X86_64,
      environment: {
        CMS_URL: props.cmsUrl,
        CLIENT_URL: props.clientUrl,
        USE_MOCK_LLM: 'false',
        AWS_REGION: this.region,
        WEBHOOK_QUEUE_URL: webhookQueue.queueUrl,
        MEDIA_BUCKET: media.bucketName,
      },
      logRetention: logs.RetentionDays.ONE_MONTH,
    })
    media.grantReadWrite(agent)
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

    new cdk.CfnOutput(this, 'AgentUrl', { value: url.url })
    new cdk.CfnOutput(this, 'MediaBucket', { value: media.bucketName })
    new cdk.CfnOutput(this, 'WebhookQueueUrl', { value: webhookQueue.queueUrl })
  }
}
