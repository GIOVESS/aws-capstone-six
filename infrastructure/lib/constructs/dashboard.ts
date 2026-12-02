import { Duration } from 'aws-cdk-lib';
import * as autoscaling from 'aws-cdk-lib/aws-autoscaling';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as logs from 'aws-cdk-lib/aws-logs';
import { Construct } from 'constructs';
import { CONFIG } from '../config';
import { Alarms } from './alarms';
import { Logging } from './logging';

export interface DashboardProps {
  alb: elbv2.ApplicationLoadBalancer;
  cluster: ecs.ICluster;
  service: ecs.FargateService;
  asg: autoscaling.AutoScalingGroup;
  alarms: Alarms;
  logging: Logging;
}

/** Logs Insights queries. Each is saved in the account (CfnQueryDefinition) and reused by a dashboard widget.
 *  `lines` are the pipe-separated commands of the query. */
export const QUERIES = {
  errorSpikes: {
    name: 'cap6/app-error-spikes',
    groups: [CONFIG.logGroups.app],
    lines: ['fields @timestamp, level, msg', 'filter level = "ERROR"', 'stats count(*) as errors by bin(1m) as minute', 'sort minute desc'],
  },
  topErrors: {
    name: 'cap6/app-top-errors',
    groups: [CONFIG.logGroups.app],
    lines: ['filter level = "ERROR"', 'stats count(*) as occurrences by msg, path', 'sort occurrences desc', 'limit 20'],
  },
  slowQueries: {
    name: 'cap6/rds-slow-queries',
    groups: [CONFIG.logGroups.rdsSlow],
    lines: [
      'fields @timestamp, @message',
      'filter @message like /Query_time/',
      'parse @message "Query_time: * " as queryTime',
      'sort @timestamp desc',
      'limit 20',
    ],
  },
  errorsVsSlowQueries: {
    name: 'cap6/errors-vs-slow-queries',
    groups: [CONFIG.logGroups.app, CONFIG.logGroups.rdsSlow],
    lines: [
      'fields @timestamp, @message, @log',
      'filter @message like /"level": "ERROR"/ or @message like /Query_time/',
      'stats count(*) as events by bin(1m) as minute, @log',
      'sort minute desc',
    ],
  },
  httpdStatus: {
    name: 'cap6/web-httpd-status-codes',
    groups: [CONFIG.logGroups.httpdAccess],
    lines: [
      'parse @message /^(?<clientIp>\\S+) \\S+ \\S+ \\[(?<ts>[^\\]]+)\\] "(?<method>\\S+) (?<url>\\S+) \\S+" (?<status>\\d{3})/',
      'stats count(*) as hits by status, bin(5m)',
      'sort bin(5m) desc',
    ],
  },
} as const;

export const queryString = (lines: readonly string[]): string => lines.join('\n| ');

/** One CloudWatch dashboard (ALB, ECS, EC2 agent metrics, RDS, alarm overview, log queries) and the saved queries. */
export class ObservabilityDashboard extends Construct {
  readonly dashboard: cloudwatch.Dashboard;

  constructor(scope: Construct, id: string, p: DashboardProps) {
    super(scope, id);
    const minute = Duration.minutes(1);

    Object.entries(QUERIES).forEach(([key, q]) => {
      new logs.CfnQueryDefinition(this, `Query-${key}`, {
        name: q.name,
        queryString: queryString(q.lines),
        logGroupNames: [...q.groups],
      });
    });

    const db = (metricName: string, statistic = 'Average') =>
      new cloudwatch.Metric({ namespace: 'AWS/RDS', metricName, statistic, period: minute, dimensionsMap: { DBInstanceIdentifier: CONFIG.db.identifier } });
    const asgDim = { AutoScalingGroupName: p.asg.autoScalingGroupName };
    const cwAgent = (metricName: string, label: string) =>
      new cloudwatch.Metric({ namespace: 'CWAgent', metricName, label, statistic: 'Average', period: minute, dimensionsMap: asgDim });
    const ecsDim = { ClusterName: p.cluster.clusterName, ServiceName: p.service.serviceName };

    const queryWidget = (title: string, q: { groups: readonly string[]; lines: readonly string[] }, view: cloudwatch.LogQueryVisualizationType) =>
      new cloudwatch.LogQueryWidget({ title, logGroupNames: [...q.groups], queryLines: [...q.lines], view, width: 12, height: 6 });

    this.dashboard = new cloudwatch.Dashboard(this, 'Dashboard', {
      dashboardName: CONFIG.dashboardName,
      defaultInterval: Duration.hours(3),
    });

    this.dashboard.addWidgets(
      new cloudwatch.AlarmStatusWidget({ title: 'Alarm overview', alarms: p.alarms.all, width: 24, height: 3 }),
    );
    this.dashboard.addWidgets(
      new cloudwatch.GraphWidget({
        title: 'ALB requests and 5xx responses',
        left: [p.alb.metrics.requestCount({ period: minute, statistic: 'Sum', label: 'Requests' })],
        right: [
          p.alb.metrics.httpCodeTarget(elbv2.HttpCodeTarget.TARGET_5XX_COUNT, { period: minute, statistic: 'Sum', label: 'Target 5xx' }),
          p.alb.metrics.httpCodeElb(elbv2.HttpCodeElb.ELB_5XX_COUNT, { period: minute, statistic: 'Sum', label: 'ELB 5xx' }),
        ],
        width: 12, height: 6,
      }),
      new cloudwatch.GraphWidget({
        title: 'ALB 5xx rate (%) with alarm line',
        left: [p.alarms.alb5xxRate],
        leftAnnotations: [p.alarms.alb5xx.toAnnotation()],
        leftYAxis: { min: 0, max: 100 },
        width: 12, height: 6,
      }),
    );
    this.dashboard.addWidgets(
      new cloudwatch.GraphWidget({
        title: 'ECS CPU and memory (app service)',
        left: [p.service.metricCpuUtilization({ period: minute, label: 'CPU %' }), p.service.metricMemoryUtilization({ period: minute, label: 'Memory %' })],
        leftAnnotations: [p.alarms.ecsCpu.toAnnotation()],
        leftYAxis: { min: 0, max: 100 },
        width: 12, height: 6,
      }),
      new cloudwatch.GraphWidget({
        title: 'ECS running tasks (restart remediation shows here)',
        left: [new cloudwatch.Metric({ namespace: 'ECS/ContainerInsights', metricName: 'RunningTaskCount', statistic: 'Average', period: minute, dimensionsMap: ecsDim })],
        width: 12, height: 6,
      }),
    );
    this.dashboard.addWidgets(
      new cloudwatch.GraphWidget({
        title: 'EC2 web tier CPU (CloudWatch Agent)',
        left: [cwAgent('cpu_usage_user', 'user %'), cwAgent('cpu_usage_system', 'system %')],
        width: 12, height: 6,
      }),
      new cloudwatch.GraphWidget({
        title: 'EC2 web tier memory and disk (CloudWatch Agent)',
        left: [cwAgent('mem_used_percent', 'memory used %'), cwAgent('disk_used_percent', 'disk used %')],
        leftYAxis: { min: 0, max: 100 },
        width: 12, height: 6,
      }),
    );
    this.dashboard.addWidgets(
      new cloudwatch.GraphWidget({
        title: 'RDS CPU and connections',
        left: [db('CPUUtilization')],
        right: [db('DatabaseConnections')],
        width: 8, height: 6,
      }),
      new cloudwatch.GraphWidget({
        title: 'RDS read and write latency (s)',
        left: [db('ReadLatency'), db('WriteLatency')],
        width: 8, height: 6,
      }),
      new cloudwatch.GraphWidget({
        title: 'RDS database load (Database Insights, average active sessions)',
        left: [db('DBLoad'), db('DBLoadCPU'), db('DBLoadNonCPU')],
        width: 8, height: 6,
      }),
    );
    this.dashboard.addWidgets(
      new cloudwatch.GraphWidget({
        title: 'ErrorCount (log metric filter, 5 min sum) with alarm line',
        left: [p.alarms.errorMetric],
        leftAnnotations: [p.alarms.errorCount.toAnnotation()],
        width: 12, height: 6,
      }),
      queryWidget('Errors per minute (Logs Insights)', QUERIES.errorSpikes, cloudwatch.LogQueryVisualizationType.BAR),
    );
    this.dashboard.addWidgets(
      queryWidget('RDS slow queries', QUERIES.slowQueries, cloudwatch.LogQueryVisualizationType.TABLE),
      queryWidget('App errors vs slow queries per minute', QUERIES.errorsVsSlowQueries, cloudwatch.LogQueryVisualizationType.TABLE),
    );
  }
}
