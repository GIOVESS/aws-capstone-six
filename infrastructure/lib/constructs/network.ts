import * as ec2 from 'aws-cdk-lib/aws-ec2';
import { Construct } from 'constructs';
import { CONFIG } from '../config';

/** Two-AZ VPC. Public subnets hold the ALB, the EC2 web tier and the Fargate tasks (no NAT gateway,
 *  to keep cost down). The database lives in isolated subnets with no route to the internet. */
export class Network extends Construct {
  readonly vpc: ec2.Vpc;
  readonly albSg: ec2.SecurityGroup;
  readonly webSg: ec2.SecurityGroup;
  readonly appSg: ec2.SecurityGroup;
  readonly dbSg: ec2.SecurityGroup;

  constructor(scope: Construct, id: string) {
    super(scope, id);

    this.vpc = new ec2.Vpc(this, 'Vpc', {
      maxAzs: CONFIG.azCount,
      natGateways: 0,
      subnetConfiguration: [
        { name: 'public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
        { name: 'data', subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 24 },
      ],
    });
    this.vpc.addGatewayEndpoint('S3', { service: ec2.GatewayVpcEndpointAwsService.S3 });

    const sg = (name: string, description: string) =>
      new ec2.SecurityGroup(this, name, { vpc: this.vpc, description, allowAllOutbound: true });

    this.albSg = sg('AlbSg', 'Public ALB');
    this.webSg = sg('WebSg', 'EC2 web tier');
    this.appSg = sg('AppSg', 'Fargate app tier');
    this.dbSg = sg('DbSg', 'MySQL');

    this.albSg.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(80), 'HTTP from the internet');
    this.webSg.addIngressRule(this.albSg, ec2.Port.tcp(80), 'ALB to web instances');
    this.appSg.addIngressRule(this.albSg, ec2.Port.tcp(CONFIG.appPort), 'ALB to app tasks');
    this.dbSg.addIngressRule(this.appSg, ec2.Port.tcp(CONFIG.db.port), 'app tier to MySQL');
  }
}
