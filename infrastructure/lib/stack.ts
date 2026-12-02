import { CfnOutput, Stack, StackProps } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import { CONFIG } from './config';
import { Alarms } from './constructs/alarms';
import { AppTier } from './constructs/app-tier';
import { DataTier } from './constructs/data';
import { ObservabilityDashboard } from './constructs/dashboard';
import { Entry } from './constructs/entry';
import { Logging } from './constructs/logging';
import { Network } from './constructs/network';
import { Remediation } from './constructs/remediation';
import { WebTier } from './constructs/web-tier';

export interface ObservabilityStackProps extends StackProps {
  alertEmail: string;
}

/** Three-tier workload (EC2 web, Fargate app, RDS MySQL) plus the observability layer around it. */
export class ObservabilityStack extends Stack {
  constructor(scope: Construct, id: string, props: ObservabilityStackProps) {
    super(scope, id, props);

    const net = new Network(this, 'Network');
    const logging = new Logging(this, 'Logging');
    const data = new DataTier(this, 'Data', net, logging);
    const entry = new Entry(this, 'Entry', net);
    const web = new WebTier(this, 'Web', net, entry, logging);
    const app = new AppTier(this, 'App', net, entry, data, logging);
    const alarms = new Alarms(this, 'Alarms', { service: app.service, alb: entry.alb, appLogGroup: logging.app });
    const remediation = new Remediation(this, 'Remediation', { alarms, service: app.service, alertEmail: props.alertEmail });
    new ObservabilityDashboard(this, 'Dash', { alb: entry.alb, cluster: app.cluster, service: app.service, asg: web.asg, alarms, logging });

    const out = (id: string, value: string, description: string) => new CfnOutput(this, id, { value, description });
    out('AlbDnsName', entry.alb.loadBalancerDnsName, 'ALB DNS name');
    out('SiteUrl', `http://${entry.alb.loadBalancerDnsName}`, 'Site URL');
    out('ClusterName', app.cluster.clusterName, 'ECS cluster');
    out('AppServiceName', app.service.serviceName, 'ECS app service');
    out('AsgName', web.asg.autoScalingGroupName, 'EC2 web Auto Scaling group');
    out('DbInstanceId', data.db.instanceIdentifier, 'RDS instance identifier');
    out('TopicArn', remediation.topic.topicArn, 'SNS alert topic');
    out('ArchiveBucket', logging.archive.bucketName, 'S3 bucket receiving logs from Firehose');
    out('FirehoseName', CONFIG.firehose.name, 'Firehose delivery stream');
    out('DashboardName', CONFIG.dashboardName, 'CloudWatch dashboard');
    out('RestartFunction', remediation.restartFn.functionName, 'Lambda that restarts ECS tasks');
    out('TagFunction', remediation.tagFn.functionName, 'Lambda that tags EC2 instances');
    out('AlarmNames', alarms.all.map((a) => a.alarmName).join(','), 'The three alarms');
  }
}
