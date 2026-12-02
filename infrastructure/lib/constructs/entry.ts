import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import { Construct } from 'constructs';
import { Network } from './network';

/** One internet-facing ALB. `/` goes to the EC2 web tier, `/api/*` goes to the Fargate app tier. */
export class Entry extends Construct {
  readonly alb: elbv2.ApplicationLoadBalancer;
  readonly listener: elbv2.ApplicationListener;

  constructor(scope: Construct, id: string, net: Network) {
    super(scope, id);
    this.alb = new elbv2.ApplicationLoadBalancer(this, 'Alb', {
      vpc: net.vpc,
      internetFacing: true,
      securityGroup: net.albSg,
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
    });
    this.listener = this.alb.addListener('Http', { port: 80, open: false });
  }
}
