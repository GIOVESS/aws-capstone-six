import { Duration } from 'aws-cdk-lib';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as logs from 'aws-cdk-lib/aws-logs';
import { Construct } from 'constructs';
import { CONFIG } from '../config';

export interface AlarmProps {
  service: ecs.FargateService;
  alb: elbv2.ApplicationLoadBalancer;
  appLogGroup: logs.LogGroup;
}

/** The three required alarms. None of them has a direct action: EventBridge reacts to the state change. */
export class Alarms extends Construct {
  readonly ecsCpu: cloudwatch.Alarm;
  readonly alb5xx: cloudwatch.Alarm;
  readonly errorCount: cloudwatch.Alarm;
  readonly all: cloudwatch.Alarm[];
  readonly errorMetric: cloudwatch.Metric;
  readonly alb5xxRate: cloudwatch.MathExpression;

  constructor(scope: Construct, id: string, p: AlarmProps) {
    super(scope, id);
    const minute = Duration.minutes(1);

    // 1. ECS service CPU above 80 percent for 2 consecutive minutes.
    this.ecsCpu = new cloudwatch.Alarm(this, 'EcsCpu', {
      alarmName: CONFIG.alarms.ecsCpu.name,
      alarmDescription: 'Fargate app service average CPU above 80 percent',
      metric: p.service.metricCpuUtilization({ period: minute, statistic: 'Average' }),
      threshold: CONFIG.alarms.ecsCpu.threshold,
      evaluationPeriods: 2,
      datapointsToAlarm: 2,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });

    // 2. ALB 5xx responses above 5 percent of requests. Ignored below 10 requests a minute so one
    //    failed request on an idle site does not page anyone.
    const requests = p.alb.metrics.requestCount({ period: minute, statistic: 'Sum' });
    const target5xx = p.alb.metrics.httpCodeTarget(elbv2.HttpCodeTarget.TARGET_5XX_COUNT, { period: minute, statistic: 'Sum' });
    const elb5xx = p.alb.metrics.httpCodeElb(elbv2.HttpCodeElb.ELB_5XX_COUNT, { period: minute, statistic: 'Sum' });
    this.alb5xxRate = new cloudwatch.MathExpression({
      label: 'ALB 5xx rate (%)',
      expression: `IF(req >= ${CONFIG.alarms.alb5xx.minRequests}, 100 * (FILL(t5, 0) + FILL(e5, 0)) / req, 0)`,
      usingMetrics: { req: requests, t5: target5xx, e5: elb5xx },
      period: minute,
    });
    this.alb5xx = new cloudwatch.Alarm(this, 'Alb5xx', {
      alarmName: CONFIG.alarms.alb5xx.name,
      alarmDescription: 'ALB HTTP 5xx above 5 percent of requests',
      metric: this.alb5xxRate,
      threshold: CONFIG.alarms.alb5xx.thresholdPercent,
      evaluationPeriods: 1,
      datapointsToAlarm: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });

    // 3. More than 10 application errors in 5 minutes, counted from JSON log lines with level ERROR.
    p.appLogGroup.addMetricFilter('ErrorCountFilter', {
      filterName: 'cap6-error-count',
      metricNamespace: CONFIG.metrics.namespace,
      metricName: CONFIG.metrics.errorCount,
      filterPattern: logs.FilterPattern.stringValue('$.level', '=', 'ERROR'),
      metricValue: '1',
      defaultValue: 0,
      unit: cloudwatch.Unit.COUNT,
    });
    this.errorMetric = new cloudwatch.Metric({
      namespace: CONFIG.metrics.namespace,
      metricName: CONFIG.metrics.errorCount,
      statistic: 'Sum',
      period: Duration.minutes(CONFIG.alarms.errorCount.periodMinutes),
    });
    this.errorCount = new cloudwatch.Alarm(this, 'ErrorCount', {
      alarmName: CONFIG.alarms.errorCount.name,
      alarmDescription: 'More than 10 ERROR log lines in 5 minutes',
      metric: this.errorMetric,
      threshold: CONFIG.alarms.errorCount.threshold,
      evaluationPeriods: 1,
      datapointsToAlarm: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });

    this.all = [this.ecsCpu, this.alb5xx, this.errorCount];
  }
}
