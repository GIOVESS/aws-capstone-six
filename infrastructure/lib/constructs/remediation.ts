import { Duration, RemovalPolicy } from 'aws-cdk-lib';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subscriptions from 'aws-cdk-lib/aws-sns-subscriptions';
import { Construct } from 'constructs';
import * as path from 'path';
import { Stack } from 'aws-cdk-lib';
import { CONFIG } from '../config';
import { Alarms } from './alarms';

export interface RemediationProps {
  alarms: Alarms;
  service: ecs.FargateService;
  alertEmail: string;
}

/** EventBridge rules turn alarm state changes into actions:
 *    cap6-ecs-cpu-high     -> restart ECS tasks (Lambda) + SNS
 *    cap6-alb-5xx-rate     -> tag web instances "investigate" (Lambda) + SNS
 *    cap6-app-error-count  -> restart ECS tasks + tag web instances + SNS
 *  A last rule sends an SNS message when any of the alarms returns to OK, so the incident window is closed in the inbox too. */
export class Remediation extends Construct {
  readonly topic: sns.Topic;
  readonly restartFn: lambda.Function;
  readonly tagFn: lambda.Function;
  readonly rules: events.Rule[] = [];

  constructor(scope: Construct, id: string, p: RemediationProps) {
    super(scope, id);
    const lambdaDir = (name: string) => path.join(__dirname, '..', '..', '..', 'lambdas', name);
    const fnLogGroup = (functionName: string) =>
      new logs.LogGroup(this, `${functionName}Logs`, {
        logGroupName: `/aws/lambda/${functionName}`,
        retention: logs.RetentionDays.ONE_WEEK,
        removalPolicy: RemovalPolicy.DESTROY,
      });

    this.topic = new sns.Topic(this, 'Alerts', { topicName: `${CONFIG.project}-alerts` });
    this.topic.addSubscription(new subscriptions.EmailSubscription(p.alertEmail));

    this.restartFn = new lambda.Function(this, 'RestartEcs', {
      functionName: `${CONFIG.project}-restart-ecs`,
      runtime: lambda.Runtime.PYTHON_3_13,
      handler: 'handler.lambda_handler',
      code: lambda.Code.fromAsset(lambdaDir('restart_ecs')),
      timeout: Duration.seconds(30),
      environment: { CLUSTER: p.service.cluster.clusterName, SERVICE: p.service.serviceName },
      logGroup: fnLogGroup(`${CONFIG.project}-restart-ecs`),
    });
    this.restartFn.addToRolePolicy(new iam.PolicyStatement({
      actions: ['ecs:UpdateService', 'ecs:DescribeServices'],
      resources: [p.service.serviceArn],
    }));

    this.tagFn = new lambda.Function(this, 'TagEc2', {
      functionName: `${CONFIG.project}-tag-ec2`,
      runtime: lambda.Runtime.PYTHON_3_13,
      handler: 'handler.lambda_handler',
      code: lambda.Code.fromAsset(lambdaDir('tag_ec2')),
      timeout: Duration.seconds(30),
      environment: {
        TARGET_TAG_KEY: 'Tier',
        TARGET_TAG_VALUE: 'web',
        TAG_KEY: CONFIG.investigateTag.key,
        TAG_VALUE: CONFIG.investigateTag.value,
      },
      logGroup: fnLogGroup(`${CONFIG.project}-tag-ec2`),
    });
    const stack = Stack.of(this);
    this.tagFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['ec2:DescribeInstances'], resources: ['*'] }));
    this.tagFn.addToRolePolicy(new iam.PolicyStatement({
      actions: ['ec2:CreateTags'],
      resources: [`arn:${stack.partition}:ec2:${stack.region}:${stack.account}:instance/*`],
      conditions: { StringEquals: { 'ec2:ResourceTag/Tier': 'web' } },
    }));

    const message = (state: string) => events.RuleTargetInput.fromText(
      `${state}: ${events.EventField.fromPath('$.detail.alarmName')}\n` +
      `Reason: ${events.EventField.fromPath('$.detail.state.reason')}\n` +
      `Time: ${events.EventField.fromPath('$.time')}\n` +
      `Region: ${events.EventField.fromPath('$.region')}`,
    );

    const rule = (id: string, alarm: cloudwatch.Alarm, state: 'ALARM' | 'OK', extra: events.IRuleTarget[]) => {
      const r = new events.Rule(this, id, {
        ruleName: `${CONFIG.project}-${id.toLowerCase()}`,
        description: `${alarm.alarmName} -> ${state}`,
        eventPattern: {
          source: ['aws.cloudwatch'],
          detailType: ['CloudWatch Alarm State Change'],
          detail: { alarmName: [alarm.alarmName], state: { value: [state] } },
        },
      });
      r.addTarget(new targets.SnsTopic(this.topic, { message: message(state) }));
      extra.forEach((t) => r.addTarget(t));
      this.rules.push(r);
      return r;
    };

    const restart = () => new targets.LambdaFunction(this.restartFn, { retryAttempts: 2 });
    const tag = () => new targets.LambdaFunction(this.tagFn, { retryAttempts: 2 });

    rule('EcsCpuAlarm', p.alarms.ecsCpu, 'ALARM', [restart()]);
    rule('Alb5xxAlarm', p.alarms.alb5xx, 'ALARM', [tag()]);
    rule('ErrorCountAlarm', p.alarms.errorCount, 'ALARM', [restart(), tag()]);

    const recovered = new events.Rule(this, 'AlarmRecovered', {
      ruleName: `${CONFIG.project}-alarmrecovered`,
      description: 'Any cap6 alarm back to OK',
      eventPattern: {
        source: ['aws.cloudwatch'],
        detailType: ['CloudWatch Alarm State Change'],
        detail: { alarmName: p.alarms.all.map((a) => a.alarmName), state: { value: ['OK'] } },
      },
    });
    recovered.addTarget(new targets.SnsTopic(this.topic, { message: message('OK') }));
    this.rules.push(recovered);
  }
}
