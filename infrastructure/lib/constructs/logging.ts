import { RemovalPolicy } from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as firehose from 'aws-cdk-lib/aws-kinesisfirehose';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import { Construct } from 'constructs';
import { CONFIG } from '../config';

/** Central log groups, plus the Firehose -> S3 archive that every log group is subscribed to.
 *  Log groups are created here with fixed names so agents, ECS, RDS and the subscription
 *  filters can all refer to them before any data exists. */
export class Logging extends Construct {
  readonly httpdAccess: logs.LogGroup;
  readonly httpdError: logs.LogGroup;
  readonly app: logs.LogGroup;
  readonly rdsSlow: logs.LogGroup;
  readonly rdsError: logs.LogGroup;
  readonly all: logs.LogGroup[];
  readonly archive: s3.Bucket;
  readonly stream: firehose.CfnDeliveryStream;

  constructor(scope: Construct, id: string) {
    super(scope, id);

    const group = (name: string, logGroupName: string) =>
      new logs.LogGroup(this, name, {
        logGroupName,
        retention: logs.RetentionDays.ONE_WEEK,
        removalPolicy: RemovalPolicy.DESTROY,
      });
    this.httpdAccess = group('HttpdAccess', CONFIG.logGroups.httpdAccess);
    this.httpdError = group('HttpdError', CONFIG.logGroups.httpdError);
    this.app = group('App', CONFIG.logGroups.app);
    this.rdsSlow = group('RdsSlow', CONFIG.logGroups.rdsSlow);
    this.rdsError = group('RdsError', CONFIG.logGroups.rdsError);
    this.all = [this.httpdAccess, this.httpdError, this.app, this.rdsSlow, this.rdsError];

    // ---- long-term archive: CloudWatch Logs -> Firehose -> S3 ----
    this.archive = new s3.Bucket(this, 'Archive', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    const firehoseRole = new iam.Role(this, 'FirehoseRole', {
      assumedBy: new iam.ServicePrincipal('firehose.amazonaws.com'),
    });
    this.archive.grantReadWrite(firehoseRole);

    this.stream = new firehose.CfnDeliveryStream(this, 'Stream', {
      deliveryStreamName: CONFIG.firehose.name,
      deliveryStreamType: 'DirectPut',
      extendedS3DestinationConfiguration: {
        bucketArn: this.archive.bucketArn,
        roleArn: firehoseRole.roleArn,
        prefix: 'logs/!{timestamp:yyyy/MM/dd}/',
        errorOutputPrefix: 'errors/!{firehose:error-output-type}/!{timestamp:yyyy/MM/dd}/',
        compressionFormat: 'GZIP',
        bufferingHints: { intervalInSeconds: CONFIG.firehose.bufferSeconds, sizeInMBs: 1 },
      },
    });
    this.stream.node.addDependency(firehoseRole);

    // CloudWatch Logs needs its own role to put records into the stream.
    const logsToFirehose = new iam.Role(this, 'LogsToFirehoseRole', {
      assumedBy: new iam.ServicePrincipal('logs.amazonaws.com'),
    });
    logsToFirehose.addToPolicy(new iam.PolicyStatement({
      actions: ['firehose:PutRecord', 'firehose:PutRecordBatch'],
      resources: [this.stream.attrArn],
    }));

    this.all.forEach((lg, i) => {
      const filter = new logs.CfnSubscriptionFilter(this, `ToFirehose${i}`, {
        logGroupName: lg.logGroupName,
        destinationArn: this.stream.attrArn,
        roleArn: logsToFirehose.roleArn,
        filterPattern: '', // every event
      });
      filter.node.addDependency(logsToFirehose);
      filter.node.addDependency(this.stream);
    });
  }
}
