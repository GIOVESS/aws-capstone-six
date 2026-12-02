import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { CONFIG } from '../lib/config';
import { cloudWatchAgentConfig } from '../lib/constructs/web-tier';
import { QUERIES, queryString } from '../lib/constructs/dashboard';
import { ObservabilityStack } from '../lib/stack';

const stack = new ObservabilityStack(new App(), 'Test', { alertEmail: 'ops@example.com', env: { region: CONFIG.region } });
const t = Template.fromStack(stack);
const json = JSON.stringify(t.toJSON());

describe('three-tier workload', () => {
  test('ALB routes /api/* to the app tier and everything else to the EC2 web tier', () => {
    t.resourceCountIs('AWS::ElasticLoadBalancingV2::LoadBalancer', 1);
    t.hasResourceProperties('AWS::ElasticLoadBalancingV2::ListenerRule', {
      Conditions: [{ Field: 'path-pattern', PathPatternConfig: { Values: ['/api/*'] } }],
      Priority: 10,
    });
    t.resourceCountIs('AWS::ElasticLoadBalancingV2::TargetGroup', 2);
  });

  test('web tier is an Auto Scaling group of 2 instances with IMDSv2 and detailed monitoring', () => {
    t.hasResourceProperties('AWS::AutoScaling::AutoScalingGroup', { MinSize: '2', MaxSize: '2', HealthCheckType: 'ELB' });
    t.hasResourceProperties('AWS::EC2::LaunchTemplate', {
      LaunchTemplateData: Match.objectLike({ MetadataOptions: Match.objectLike({ HttpTokens: 'required' }), Monitoring: { Enabled: true } }),
    });
  });

  test('web instances are tagged Tier=web so remediation can find them', () => {
    t.hasResourceProperties('AWS::AutoScaling::AutoScalingGroup', {
      Tags: Match.arrayWith([Match.objectLike({ Key: 'Tier', Value: 'web', PropagateAtLaunch: true })]),
    });
  });

  test('app tier runs on Fargate with an X-Ray daemon sidecar that is not essential', () => {
    t.hasResourceProperties('AWS::ECS::Service', { LaunchType: 'FARGATE', DesiredCount: CONFIG.app.count });
    t.hasResourceProperties('AWS::ECS::TaskDefinition', {
      ContainerDefinitions: Match.arrayWith([Match.objectLike({ Name: 'xray-daemon', Essential: false, Image: CONFIG.xrayDaemonImage })]),
    });
    t.hasResourceProperties('AWS::ECS::TaskDefinition', {
      ContainerDefinitions: Match.arrayWith([Match.objectLike({ Name: 'app', Essential: true, LogConfiguration: Match.objectLike({ LogDriver: 'awslogs' }) })]),
    });
  });

  test('task role can write traces to X-Ray', () => {
    expect(json).toContain('AWSXRayDaemonWriteAccess');
    t.hasResourceProperties('AWS::XRay::SamplingRule', { SamplingRule: Match.objectLike({ FixedRate: 1, URLPath: '/api/*' }) });
  });

  test('database is MySQL in isolated subnets, reachable only from the app security group', () => {
    t.hasResourceProperties('AWS::RDS::DBInstance', { Engine: 'mysql', PubliclyAccessible: false, StorageEncrypted: true });
    t.hasResourceProperties('AWS::EC2::SecurityGroupIngress', Match.objectLike({ FromPort: 3306, ToPort: 3306 }));
    expect(json).not.toContain('"CidrIp":"0.0.0.0/0","FromPort":3306');
  });
});

describe('centralised logs and metrics', () => {
  test('RDS exports error and slow query logs, has Enhanced Monitoring every 60 s and Performance Insights', () => {
    t.hasResourceProperties('AWS::RDS::DBInstance', {
      EnableCloudwatchLogsExports: ['error', 'slowquery'],
      MonitoringInterval: 60,
      EnablePerformanceInsights: true,
      DBInstanceClass: 'db.t3.medium',
    });
    t.hasResourceProperties('AWS::RDS::DBParameterGroup', { Parameters: Match.objectLike({ slow_query_log: '1', long_query_time: '1' }) });
  });

  test('Database Insights is never asked for on an unsupported (micro or small) class', () => {
    expect(CONFIG.db.identifier).toBe('cap6-db');
    t.hasResourceProperties('AWS::RDS::DBInstance', { DBInstanceClass: Match.not(Match.stringLikeRegexp('micro|small')) });
  });

  test('five log groups exist with fixed names and one week retention', () => {
    Object.values(CONFIG.logGroups).forEach((name) => {
      t.hasResourceProperties('AWS::Logs::LogGroup', { LogGroupName: name, RetentionInDays: 7 });
    });
  });

  test('CloudWatch Agent config collects CPU, memory, disk and both httpd logs', () => {
    const cfg: any = cloudWatchAgentConfig();
    expect(Object.keys(cfg.metrics.metrics_collected).sort()).toEqual(['cpu', 'disk', 'mem']);
    const files = cfg.logs.logs_collected.files.collect_list.map((f: any) => f.file_path);
    expect(files).toEqual(['/var/log/httpd/access_log', '/var/log/httpd/error_log']);
    expect(json).toContain('amazon-cloudwatch-agent-ctl');
    expect(json).toContain('CloudWatchAgentServerPolicy');
  });

  test('every log group streams to one Firehose delivery stream that lands in S3', () => {
    t.resourceCountIs('AWS::Logs::SubscriptionFilter', 5);
    t.hasResourceProperties('AWS::KinesisFirehose::DeliveryStream', {
      DeliveryStreamName: CONFIG.firehose.name,
      ExtendedS3DestinationConfiguration: Match.objectLike({ CompressionFormat: 'GZIP', BufferingHints: { IntervalInSeconds: 60, SizeInMBs: 1 } }),
    });
    t.hasResourceProperties('AWS::S3::Bucket', { PublicAccessBlockConfiguration: Match.objectLike({ BlockPublicAcls: true, RestrictPublicBuckets: true }) });
  });
});

describe('alarms and automation', () => {
  test('the three required alarms exist with the required thresholds', () => {
    t.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'cap6-ecs-cpu-high', Namespace: 'AWS/ECS', MetricName: 'CPUUtilization', Threshold: 80, ComparisonOperator: 'GreaterThanThreshold',
    });
    t.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'cap6-alb-5xx-rate', Threshold: 5, Metrics: Match.arrayWith([Match.objectLike({ Expression: Match.stringLikeRegexp('100 \\*') })]),
    });
    t.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'cap6-app-error-count', Namespace: 'Cap6/App', MetricName: 'ErrorCount', Threshold: 10, Period: 300, Statistic: 'Sum',
    });
  });

  test('ErrorCount comes from a JSON metric filter on level ERROR', () => {
    t.hasResourceProperties('AWS::Logs::MetricFilter', {
      FilterPattern: '{ $.level = "ERROR" }',
      MetricTransformations: [Match.objectLike({ MetricNamespace: 'Cap6/App', MetricName: 'ErrorCount', DefaultValue: 0 })],
    });
  });

  test('alarms have no direct actions: EventBridge owns the reaction', () => {
    const alarms = t.findResources('AWS::CloudWatch::Alarm');
    Object.values(alarms).forEach((a: any) => expect(a.Properties.AlarmActions).toBeUndefined());
  });

  test('each alarm has an EventBridge rule on its ALARM state change', () => {
    ['cap6-ecs-cpu-high', 'cap6-alb-5xx-rate', 'cap6-app-error-count'].forEach((name) => {
      const rules = Object.values(t.findResources('AWS::Events::Rule')).filter((r: any) => JSON.stringify(r.Properties.EventPattern).includes('"ALARM"'));
      expect(rules.length).toBe(3);
      expect(json).toContain(name);
    });
    t.hasResourceProperties('AWS::Events::Rule', {
      EventPattern: { source: ['aws.cloudwatch'], 'detail-type': ['CloudWatch Alarm State Change'], detail: Match.objectLike({ state: { value: ['ALARM'] } }) },
    });
  });

  test('ErrorCount rule fans out to SNS, the restart Lambda and the tag Lambda', () => {
    const rule: any = Object.values(t.findResources('AWS::Events::Rule')).find((r: any) => JSON.stringify(r.Properties.Description).includes('AlarmsErrorCount'));
    expect(rule.Properties.Targets).toHaveLength(3);
  });

  test('Lambda remediations are least privilege', () => {
    t.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: { Statement: Match.arrayWith([Match.objectLike({ Action: ['ecs:UpdateService', 'ecs:DescribeServices'] })]) },
    });
    t.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: { Statement: Match.arrayWith([Match.objectLike({ Action: 'ec2:CreateTags', Condition: { StringEquals: { 'ec2:ResourceTag/Tier': 'web' } } })]) },
    });
    t.hasResourceProperties('AWS::Lambda::Function', { FunctionName: 'cap6-restart-ecs', Runtime: 'python3.13' });
    t.hasResourceProperties('AWS::Lambda::Function', { FunctionName: 'cap6-tag-ec2', Runtime: 'python3.13' });
  });

  test('SNS topic has the email subscription', () => {
    t.hasResourceProperties('AWS::SNS::Subscription', { Protocol: 'email', Endpoint: 'ops@example.com' });
  });
});

describe('dashboard and saved queries', () => {
  test('dashboard has ALB, ECS, RDS, EC2 agent, alarm overview and log widgets', () => {
    const dash: any = Object.values(t.findResources('AWS::CloudWatch::Dashboard'))[0];
    const body = JSON.stringify(dash.Properties.DashboardBody);
    ['AWS/ApplicationELB', 'AWS/ECS', 'AWS/RDS', 'CWAgent', 'Alarm overview', 'DBLoad', 'HTTPCode_Target_5XX_Count', 'log'].forEach((s) => expect(body).toContain(s));
    expect(dash.Properties.DashboardName).toBe(CONFIG.dashboardName);
  });

  test('every Logs Insights query is saved', () => {
    t.resourceCountIs('AWS::Logs::QueryDefinition', Object.keys(QUERIES).length);
    t.hasResourceProperties('AWS::Logs::QueryDefinition', { Name: 'cap6/app-error-spikes', QueryString: queryString(QUERIES.errorSpikes.lines) });
  });

  test('the error spike query counts ERROR lines per minute', () => {
    expect(queryString(QUERIES.errorSpikes.lines)).toContain('filter level = "ERROR"');
    expect(queryString(QUERIES.errorSpikes.lines)).toContain('bin(1m)');
  });
});

describe('outputs', () => {
  test('exports what the scripts need', () => {
    ['AlbDnsName', 'ClusterName', 'AppServiceName', 'AsgName', 'DbInstanceId', 'TopicArn', 'ArchiveBucket', 'FirehoseName', 'AlarmNames'].forEach((o) => {
      expect(t.toJSON().Outputs).toHaveProperty(o);
    });
  });
});
