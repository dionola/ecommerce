import * as cdk from 'aws-cdk-lib'
import * as ec2 from 'aws-cdk-lib/aws-ec2'
import * as rds from 'aws-cdk-lib/aws-rds'
import type { Construct } from 'constructs'

type DataStackProps = cdk.StackProps & {
  allowedCidr?: string
}

/**
 * Aurora Serverless v2 for the CMS and agent.
 *
 * The lean AWS target has no NAT Gateway. Amplify compute is outside the VPC, so the
 * cluster is publicly reachable on 5432 with TLS and a generated secret. Restrict
 * `allowedCidr` before a real deployment; 0.0.0.0/0 is only the sandbox default.
 */
export class DataStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: DataStackProps) {
    super(scope, id, props)

    const vpc = new ec2.Vpc(this, 'Vpc', {
      maxAzs: 2,
      natGateways: 0,
      subnetConfiguration: [
        { name: 'public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
      ],
    })
    const securityGroup = new ec2.SecurityGroup(this, 'DatabaseSecurityGroup', {
      vpc,
      description: 'Aurora PostgreSQL for Payload and the agent',
      allowAllOutbound: true,
    })
    const allowedCidr = props.allowedCidr ?? '203.0.113.0/24'
    if (allowedCidr.startsWith('203.0.113.')) {
      cdk.Annotations.of(this).addWarning(
        'databaseAllowedCidr is the TEST-NET placeholder; set it to the CMS/agent egress range before deploy.',
      )
    }
    securityGroup.addIngressRule(
      ec2.Peer.ipv4(allowedCidr),
      ec2.Port.tcp(5432),
      'Payload/agent connections; restrict this in production',
    )

    const cluster = new rds.DatabaseCluster(this, 'Database', {
      engine: rds.DatabaseClusterEngine.auroraPostgres({
        version: rds.AuroraPostgresEngineVersion.VER_17_5,
      }),
      credentials: rds.Credentials.fromGeneratedSecret('payload'),
      defaultDatabaseName: 'phcommerce',
      writer: rds.ClusterInstance.serverlessV2('Writer', {
        publiclyAccessible: true,
      }),
      serverlessV2MinCapacity: 0,
      serverlessV2MaxCapacity: 2,
      serverlessV2AutoPauseDuration: cdk.Duration.minutes(5),
      vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      securityGroups: [securityGroup],
      storageEncrypted: true,
      backup: { retention: cdk.Duration.days(7) },
      cloudwatchLogsExports: ['postgresql'],
      deletionProtection: false,
    })

    new cdk.CfnOutput(this, 'DatabaseEndpoint', {
      value: cluster.clusterEndpoint.hostname,
    })
    new cdk.CfnOutput(this, 'DatabasePort', {
      value: String(cluster.clusterEndpoint.port),
    })
    new cdk.CfnOutput(this, 'DatabaseName', { value: 'phcommerce' })
    new cdk.CfnOutput(this, 'DatabaseSecretArn', {
      value: cluster.secret?.secretArn ?? '',
    })
    new cdk.CfnOutput(this, 'DatabaseSecurityGroupId', {
      value: securityGroup.securityGroupId,
    })
  }
}
