import { Duration } from 'aws-cdk-lib';
import * as ecr_assets from 'aws-cdk-lib/aws-ecr-assets';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as xray from 'aws-cdk-lib/aws-xray';
import { Construct } from 'constructs';
import * as path from 'path';
import { CONFIG } from '../config';
import { DataTier } from './data';
import { Entry } from './entry';
import { Logging } from './logging';
import { Network } from './network';

/** ECS Fargate app tier. Each task runs the Flask app plus an X-Ray daemon sidecar; logs go to CloudWatch Logs. */
export class AppTier extends Construct {
  readonly cluster: ecs.Cluster;
  readonly service: ecs.FargateService;
  readonly targetGroup: elbv2.ApplicationTargetGroup;

  constructor(scope: Construct, id: string, net: Network, entry: Entry, data: DataTier, logging: Logging) {
    super(scope, id);

    this.cluster = new ecs.Cluster(this, 'Cluster', {
      vpc: net.vpc,
      containerInsightsV2: ecs.ContainerInsights.ENABLED,
    });

    const task = new ecs.FargateTaskDefinition(this, 'Task', {
      cpu: CONFIG.app.cpu,
      memoryLimitMiB: CONFIG.app.memory,
      runtimePlatform: { cpuArchitecture: ecs.CpuArchitecture.X86_64, operatingSystemFamily: ecs.OperatingSystemFamily.LINUX },
    });
    // The daemon relays segments to X-Ray using the task role.
    task.taskRole.addManagedPolicy(iam.ManagedPolicy.fromAwsManagedPolicyName('AWSXRayDaemonWriteAccess'));

    const dbSecret = data.db.secret!;
    task.addContainer('app', {
      image: ecs.ContainerImage.fromAsset(path.join(__dirname, '..', '..', '..', 'app'), {
        platform: ecr_assets.Platform.LINUX_AMD64,
      }),
      memoryLimitMiB: CONFIG.app.memory - 128,
      portMappings: [{ containerPort: CONFIG.appPort }],
      environment: {
        DB_HOST: data.db.dbInstanceEndpointAddress,
        DB_PORT: data.db.dbInstanceEndpointPort,
        DB_NAME: CONFIG.db.name,
        DB_READ_TIMEOUT: String(CONFIG.app.dbReadTimeoutSeconds),
        APP_VERSION: '1.0.0',
        AWS_XRAY_DAEMON_ADDRESS: '127.0.0.1:2000',
        AWS_XRAY_TRACING_NAME: 'cap6-app',
        AWS_XRAY_CONTEXT_MISSING: 'IGNORE_ERROR',
      },
      secrets: {
        DB_USER: ecs.Secret.fromSecretsManager(dbSecret, 'username'),
        DB_PASSWORD: ecs.Secret.fromSecretsManager(dbSecret, 'password'),
      },
      logging: ecs.LogDrivers.awsLogs({ streamPrefix: 'app', logGroup: logging.app }),
    });
    task.addContainer('xray-daemon', {
      image: ecs.ContainerImage.fromRegistry(CONFIG.xrayDaemonImage),
      essential: false, // tracing problems must never take the app down
      cpu: 32,
      memoryReservationMiB: 64,
      command: ['-o', '-n', CONFIG.region],
      portMappings: [{ containerPort: 2000, protocol: ecs.Protocol.UDP }],
      logging: ecs.LogDrivers.awsLogs({ streamPrefix: 'xray', logGroup: logging.app }),
    });

    this.service = new ecs.FargateService(this, 'Service', {
      cluster: this.cluster,
      taskDefinition: task,
      desiredCount: CONFIG.app.count,
      securityGroups: [net.appSg],
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      assignPublicIp: true,
      circuitBreaker: { rollback: true },
      minHealthyPercent: 100,
      maxHealthyPercent: 200,
      healthCheckGracePeriod: Duration.seconds(90),
    });

    this.targetGroup = entry.listener.addTargets('App', {
      priority: 10,
      conditions: [elbv2.ListenerCondition.pathPatterns(['/api/*'])],
      port: CONFIG.appPort,
      protocol: elbv2.ApplicationProtocol.HTTP,
      targets: [this.service],
      deregistrationDelay: Duration.seconds(30),
      healthCheck: {
        path: CONFIG.healthPath, interval: Duration.seconds(15), timeout: Duration.seconds(5),
        healthyThresholdCount: 2, unhealthyThresholdCount: 2,
      },
    });

    // Sample every request on /api/* so the trace map is complete in a short demo.
    new xray.CfnSamplingRule(this, 'SampleAll', {
      samplingRule: {
        ruleName: 'cap6-all',
        priority: 100,
        fixedRate: 1,
        reservoirSize: 5,
        serviceName: '*',
        serviceType: '*',
        host: '*',
        httpMethod: '*',
        urlPath: '/api/*',
        resourceArn: '*',
        version: 1,
      },
    });

    this.service.node.addDependency(data.db);
  }
}
