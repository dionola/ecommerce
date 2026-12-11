import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as cdk from 'aws-cdk-lib'
import * as amplify from 'aws-cdk-lib/aws-amplify'
import * as iam from 'aws-cdk-lib/aws-iam'
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager'
import type { Construct } from 'constructs'

const dirname = path.dirname(fileURLToPath(import.meta.url))

type HostingStackProps = cdk.StackProps & {
  clientUrl: string
  cmsUrl: string
  /**
   * Strands Lambda function name/ARN for the CMS chat edge
   * (STRANDS_AGENT_FUNCTION_NAME). The agent has no public URL on AWS:
   * the storefront streams through the CMS (/api/store/agent-chat).
   */
  strandsFunctionName?: string
  /** SQS queue the CMS publishes Meta webhook events to (empty = inline). */
  webhookQueueUrl?: string
  webhookQueueArn?: string
  /** SSM parameter holding DATABASE_URL, referenced as {{resolve:ssm:name}}. */
  databaseUrlParameterName?: string
  /**
   * Extra CMS env vars sourced from SSM parameters by name, e.g.
   * { PAYLOAD_SECRET: '/shop/payload-secret' }. Values use Amplify's
   * {{resolve:ssm:name}} references so secrets never land in the template.
   */
  secretParameterNames?: Record<string, string>
  /** Public client identifiers baked into the storefront build (not secrets). */
  googleClientId?: string
  turnstileSiteKey?: string
  dailyAiBudgetUsd?: string
  /** v3 feature toggle: false = no chatbot widget, no agent env, CHAT_ENABLED=false in CMS. */
  chatEnabled?: boolean
  mediaBucket: string
  githubOwner: string
  githubRepo: string
  githubTokenSecretName: string
  clientBranch: string
  cmsBranch: string
  hostedZoneName?: string
  clientDomainPrefix?: string
  cmsDomainPrefix?: string
}

function buildSpec(file: string): string {
  return fs.readFileSync(path.join(dirname, '../..', file), 'utf8')
}

function env(
  values: Record<string, string>,
): Array<amplify.CfnApp.EnvironmentVariableProperty> {
  return Object.entries(values).map(([name, value]) => ({ name, value }))
}

export class HostingStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: HostingStackProps) {
    super(scope, id, props)

    const serviceRole = new iam.Role(this, 'AmplifyServiceRole', {
      assumedBy: new iam.ServicePrincipal('amplify.amazonaws.com'),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName('AdministratorAccess-Amplify'),
      ],
    })
    // Least-privilege runtime role for the CMS compute (WEB_COMPUTE):
    // builds keep using the broad service role above, but the running
    // Payload app can only stream-invoke the Strands Lambda, publish to
    // the webhook queue, use the media bucket, and write logs — never
    // administer the account.
    const cmsRuntimeRole = new iam.Role(this, 'CmsRuntimeRole', {
      assumedBy: new iam.ServicePrincipal('amplify.amazonaws.com'),
      description: 'Scoped runtime permissions for the Payload CMS on Amplify WEB_COMPUTE',
      inlinePolicies: {
        CmsRuntimePolicy: new iam.PolicyDocument({
          statements: [
            new iam.PolicyStatement({
              actions: ['logs:CreateLogGroup', 'logs:CreateLogStream', 'logs:PutLogEvents'],
              resources: [`arn:aws:logs:${this.region}:${this.account}:log-group:/aws/amplify/*:*`],
            }),
            new iam.PolicyStatement({
              actions: ['s3:ListBucket'],
              resources: [`arn:aws:s3:::${props.mediaBucket}`],
            }),
            new iam.PolicyStatement({
              actions: ['s3:GetObject', 's3:PutObject', 's3:DeleteObject'],
              resources: [`arn:aws:s3:::${props.mediaBucket}/*`],
            }),
            ...(props.strandsFunctionName
              ? [
                  new iam.PolicyStatement({
                    actions: ['lambda:InvokeFunction', 'lambda:InvokeFunctionStream'],
                    resources: [props.strandsFunctionName],
                  }),
                ]
              : []),
            ...(props.webhookQueueArn
              ? [
                  new iam.PolicyStatement({
                    actions: ['sqs:SendMessage'],
                    resources: [props.webhookQueueArn],
                  }),
                ]
              : []),
          ],
        }),
      },
    })
    const accessToken = secretsmanager.Secret.fromSecretNameV2(
      this,
      'GitHubToken',
      props.githubTokenSecretName,
    ).secretValue.unsafeUnwrap()

    const client = new amplify.CfnApp(this, 'ClientApp', {
      name: 'dionola-client',
      repository: `https://github.com/${props.githubOwner}/${props.githubRepo}`,
      accessToken,
      platform: 'WEB',
      iamServiceRole: serviceRole.roleArn,
      environmentVariables: env({
        VITE_CMS_URL: props.cmsUrl,
        // Explicit empty selects the CMS-edge chat transport.
        VITE_AGENT_URL: '',
        VITE_CHAT_ENABLED: String(props.chatEnabled ?? true),
        VITE_GOOGLE_CLIENT_ID: props.googleClientId ?? '',
        VITE_TURNSTILE_SITE_KEY: props.turnstileSiteKey ?? '',
      }),
      customRules: [
        {
          source:
            '</^[^.]+$|^\\.(?!(css|gif|ico|jpg|js|png|txt|svg|woff|woff2|ttf|map|json)$)([^.]+$)/>',
          target: '/index.html',
          status: '200',
        },
      ],
    })
    new amplify.CfnBranch(this, 'ClientBranch', {
      appId: client.attrAppId,
      branchName: props.clientBranch,
      stage: 'PRODUCTION',
      enableAutoBuild: true,
      buildSpec: buildSpec('client/amplify.yml'),
      environmentVariables: env({
        VITE_CMS_URL: props.cmsUrl,
        VITE_AGENT_URL: '',
        VITE_CHAT_ENABLED: String(props.chatEnabled ?? true),
        VITE_GOOGLE_CLIENT_ID: props.googleClientId ?? '',
        VITE_TURNSTILE_SITE_KEY: props.turnstileSiteKey ?? '',
      }),
    })

    const cmsEnvironment: Record<string, string> = {
      NEXT_PUBLIC_SERVER_URL: props.cmsUrl,
      CLIENT_URL: props.clientUrl,
      MEDIA_STORAGE: 's3',
      S3_BUCKET: props.mediaBucket,
      AWS_REGION: this.region,
      CHAT_ENABLED: String(props.chatEnabled ?? true),
      STRANDS_AGENT_FUNCTION_NAME: props.strandsFunctionName ?? '',
      WEBHOOK_QUEUE_URL: props.webhookQueueUrl ?? '',
      DAILY_AI_BUDGET_USD: props.dailyAiBudgetUsd ?? '1',
    }
    if (props.databaseUrlParameterName) {
      cmsEnvironment.DATABASE_URL = `{{resolve:ssm:${props.databaseUrlParameterName}}}`
    }
    for (const [name, parameter] of Object.entries(props.secretParameterNames ?? {})) {
      if (parameter) cmsEnvironment[name] = `{{resolve:ssm:${parameter}}}`
    }

    const cms = new amplify.CfnApp(this, 'CmsApp', {
      name: 'dionola-cms',
      repository: `https://github.com/${props.githubOwner}/${props.githubRepo}`,
      accessToken,
      platform: 'WEB_COMPUTE',
      iamServiceRole: serviceRole.roleArn,
      computeRoleArn: cmsRuntimeRole.roleArn,
      environmentVariables: env(cmsEnvironment),
    })
    new amplify.CfnBranch(this, 'CmsBranch', {
      appId: cms.attrAppId,
      branchName: props.cmsBranch,
      stage: 'PRODUCTION',
      enableAutoBuild: true,
      buildSpec: buildSpec('cms/amplify.yml'),
      environmentVariables: env(cmsEnvironment),
    })

    if (props.hostedZoneName && props.clientDomainPrefix) {
      new amplify.CfnDomain(this, 'ClientDomain', {
        appId: client.attrAppId,
        domainName: props.hostedZoneName,
        subDomainSettings: [
          { branchName: props.clientBranch, prefix: props.clientDomainPrefix },
        ],
      })
    }
    if (props.hostedZoneName && props.cmsDomainPrefix) {
      new amplify.CfnDomain(this, 'CmsDomain', {
        appId: cms.attrAppId,
        domainName: props.hostedZoneName,
        subDomainSettings: [
          { branchName: props.cmsBranch, prefix: props.cmsDomainPrefix },
        ],
      })
    }

    new cdk.CfnOutput(this, 'ClientAppId', { value: client.attrAppId })
    new cdk.CfnOutput(this, 'CmsAppId', { value: cms.attrAppId })
    new cdk.CfnOutput(this, 'ClientDefaultDomain', {
      value: client.attrDefaultDomain,
    })
    new cdk.CfnOutput(this, 'CmsDefaultDomain', { value: cms.attrDefaultDomain })
  }
}
