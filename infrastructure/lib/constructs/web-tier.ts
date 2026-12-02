import { Duration, Tags } from 'aws-cdk-lib';
import * as autoscaling from 'aws-cdk-lib/aws-autoscaling';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as iam from 'aws-cdk-lib/aws-iam';
import { Construct } from 'constructs';
import * as fs from 'fs';
import * as path from 'path';
import { CONFIG } from '../config';
import { Entry } from './entry';
import { Logging } from './logging';
import { Network } from './network';

/** Builds the CloudWatch Agent configuration: CPU, memory and disk metrics plus the httpd logs. */
export function cloudWatchAgentConfig(): object {
  return {
    agent: { metrics_collection_interval: 60, run_as_user: 'root' },
    metrics: {
      namespace: 'CWAgent',
      append_dimensions: { AutoScalingGroupName: '${aws:AutoScalingGroupName}', InstanceId: '${aws:InstanceId}' },
      aggregation_dimensions: [['AutoScalingGroupName']],
      metrics_collected: {
        cpu: { measurement: ['cpu_usage_idle', 'cpu_usage_user', 'cpu_usage_system'], totalcpu: true },
        mem: { measurement: ['mem_used_percent'] },
        disk: { measurement: ['used_percent'], resources: ['/'] },
      },
    },
    logs: {
      logs_collected: {
        files: {
          collect_list: [
            { file_path: '/var/log/httpd/access_log', log_group_name: CONFIG.logGroups.httpdAccess, log_stream_name: '{instance_id}' },
            { file_path: '/var/log/httpd/error_log', log_group_name: CONFIG.logGroups.httpdError, log_stream_name: '{instance_id}' },
          ],
        },
      },
    },
  };
}

/** EC2 web tier: two Apache instances in an Auto Scaling group behind the ALB, each running the CloudWatch Agent. */
export class WebTier extends Construct {
  readonly asg: autoscaling.AutoScalingGroup;

  constructor(scope: Construct, id: string, net: Network, entry: Entry, logging: Logging) {
    super(scope, id);

    const role = new iam.Role(this, 'Role', { assumedBy: new iam.ServicePrincipal('ec2.amazonaws.com') });
    role.addManagedPolicy(iam.ManagedPolicy.fromAwsManagedPolicyName('CloudWatchAgentServerPolicy'));
    role.addManagedPolicy(iam.ManagedPolicy.fromAwsManagedPolicyName('AmazonSSMManagedInstanceCore'));

    const page = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'web', 'index.html'), 'utf8');
    const userData = ec2.UserData.forLinux();
    userData.addCommands(
      'set -euxo pipefail',
      'dnf install -y httpd amazon-cloudwatch-agent',
      'systemctl enable --now httpd',
      `cat > /var/www/html/index.html <<'HTML'\n${page}\nHTML`,
      'echo ok > /var/www/html/health',
      'TOKEN=$(curl -s -X PUT http://169.254.169.254/latest/api/token -H "X-aws-ec2-metadata-token-ttl-seconds: 300")',
      'IID=$(curl -s -H "X-aws-ec2-metadata-token: $TOKEN" http://169.254.169.254/latest/meta-data/instance-id)',
      'AZ=$(curl -s -H "X-aws-ec2-metadata-token: $TOKEN" http://169.254.169.254/latest/meta-data/placement/availability-zone)',
      'sed -i "s/__INSTANCE_ID__/$IID/; s/__AZ__/$AZ/" /var/www/html/index.html',
      `cat > /opt/aws/amazon-cloudwatch-agent/etc/amazon-cloudwatch-agent.json <<'JSON'\n${JSON.stringify(cloudWatchAgentConfig(), null, 2)}\nJSON`,
      '/opt/aws/amazon-cloudwatch-agent/bin/amazon-cloudwatch-agent-ctl -a fetch-config -m ec2 -s -c file:/opt/aws/amazon-cloudwatch-agent/etc/amazon-cloudwatch-agent.json',
    );

    const template = new ec2.LaunchTemplate(this, 'Template', {
      machineImage: ec2.MachineImage.latestAmazonLinux2023(),
      instanceType: ec2.InstanceType.of(ec2.InstanceClass.T3, ec2.InstanceSize.MICRO),
      securityGroup: net.webSg,
      role,
      userData,
      requireImdsv2: true,
      associatePublicIpAddress: true,
      detailedMonitoring: true,
    });

    this.asg = new autoscaling.AutoScalingGroup(this, 'Asg', {
      vpc: net.vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      launchTemplate: template,
      minCapacity: CONFIG.web.count,
      maxCapacity: CONFIG.web.count,
      healthChecks: autoscaling.HealthChecks.withAdditionalChecks({
        additionalTypes: [autoscaling.AdditionalHealthCheckType.ELB],
        gracePeriod: Duration.minutes(5),
      }),
    });
    // The remediation Lambda finds instances by this tag.
    Tags.of(this.asg).add('Tier', 'web');

    entry.listener.addTargets('Web', {
      port: 80,
      protocol: elbv2.ApplicationProtocol.HTTP,
      targets: [this.asg],
      deregistrationDelay: Duration.seconds(30),
      healthCheck: {
        path: CONFIG.webHealthPath, interval: Duration.seconds(15), timeout: Duration.seconds(5),
        healthyThresholdCount: 2, unhealthyThresholdCount: 2,
      },
    });
    // Log groups exist before the agent starts pushing.
    this.asg.node.addDependency(logging.httpdAccess, logging.httpdError);
  }
}
