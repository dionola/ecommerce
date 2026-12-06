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
  agentUrl: string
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
        VITE_AGENT_URL: props.agentUrl,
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
        VITE_AGENT_URL: props.agentUrl,
      }),
    })

    const cms = new amplify.CfnApp(this, 'CmsApp', {
      name: 'dionola-cms',
      repository: `https://github.com/${props.githubOwner}/${props.githubRepo}`,
      accessToken,
      platform: 'WEB_COMPUTE',
      iamServiceRole: serviceRole.roleArn,
      computeRoleArn: serviceRole.roleArn,
      environmentVariables: env({
        NEXT_PUBLIC_SERVER_URL: props.cmsUrl,
        CLIENT_URL: props.clientUrl,
        MEDIA_STORAGE: 's3',
        S3_BUCKET: props.mediaBucket,
        AWS_REGION: this.region,
      }),
    })
    new amplify.CfnBranch(this, 'CmsBranch', {
      appId: cms.attrAppId,
      branchName: props.cmsBranch,
      stage: 'PRODUCTION',
      enableAutoBuild: true,
      buildSpec: buildSpec('cms/amplify.yml'),
      environmentVariables: env({
        NEXT_PUBLIC_SERVER_URL: props.cmsUrl,
        CLIENT_URL: props.clientUrl,
        MEDIA_STORAGE: 's3',
        S3_BUCKET: props.mediaBucket,
        AWS_REGION: this.region,
      }),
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
