import { Duration, RemovalPolicy } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as rds from 'aws-cdk-lib/aws-rds';
import { Construct } from 'constructs';
import { CONFIG } from '../config';
import { Logging } from './logging';
import { Network } from './network';

/** RDS for MySQL with everything the observability brief asks for: slow query and error logs exported to
 *  CloudWatch Logs, Enhanced Monitoring every 60 s, and Database Insights (Performance Insights data). */
export class DataTier extends Construct {
  readonly db: rds.DatabaseInstance;

  constructor(scope: Construct, id: string, net: Network, logging: Logging) {
    super(scope, id);

    const engine = rds.DatabaseInstanceEngine.mysql({ version: rds.MysqlEngineVersion.VER_8_4_10 });
    const parameterGroup = new rds.ParameterGroup(this, 'Params', {
      engine,
      description: 'cap6: slow query log on',
      parameters: {
        slow_query_log: '1',
        long_query_time: String(CONFIG.db.slowQuerySeconds),
        log_output: 'FILE',
      },
    });

    this.db = new rds.DatabaseInstance(this, 'Db', {
      instanceIdentifier: CONFIG.db.identifier,
      engine,
      parameterGroup,
      instanceType: ec2.InstanceType.of(ec2.InstanceClass.T3, ec2.InstanceSize.MEDIUM),
      vpc: net.vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
      securityGroups: [net.dbSg],
      multiAz: false,
      allocatedStorage: 20,
      storageEncrypted: true,
      databaseName: CONFIG.db.name,
      credentials: rds.Credentials.fromGeneratedSecret(CONFIG.db.adminUser),
      publiclyAccessible: false,
      backupRetention: Duration.days(1),
      deleteAutomatedBackups: true,
      deletionProtection: false,
      removalPolicy: RemovalPolicy.DESTROY,
      // observability
      cloudwatchLogsExports: ['error', 'slowquery'],
      monitoringInterval: Duration.seconds(CONFIG.db.monitoringSeconds),
      enablePerformanceInsights: true,
      performanceInsightRetention: rds.PerformanceInsightRetention.DEFAULT, // 7 days, free
    });
    // The log groups must exist (with retention and subscription filters) before RDS starts exporting.
    this.db.node.addDependency(logging.rdsSlow, logging.rdsError);
  }
}
