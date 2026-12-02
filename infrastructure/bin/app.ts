#!/usr/bin/env node
import { App, Tags } from 'aws-cdk-lib';
import { CONFIG } from '../lib/config';
import { ObservabilityStack } from '../lib/stack';

const alertEmail = process.env.ALERT_EMAIL;
if (!alertEmail || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(alertEmail)) {
  throw new Error('ALERT_EMAIL is not set to an email address. Run: export ALERT_EMAIL=you@example.com');
}

const app = new App();
new ObservabilityStack(app, CONFIG.stackName, {
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: CONFIG.region },
  alertEmail,
});
Tags.of(app).add('Project', CONFIG.project);
