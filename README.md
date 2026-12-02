# Capstone 6: Observability-as-a-Service

Centralized monitoring, logging and automated incident response for a three-tier app on AWS. CDK (TypeScript), one stack, `us-east-1`.

![Architecture](docs/architecture.png)

## What it builds

| Tier / concern | Implementation |
|---|---|
| Web | ALB, EC2 Auto Scaling group (2 x t3.micro, httpd), CloudWatch Agent (CPU, memory, disk, httpd access and error logs) |
| App | ECS Fargate service (2 tasks) on `/api/*`, JSON logs to CloudWatch, X-Ray daemon sidecar, Container Insights |
| Data | RDS MySQL 8.4 (db.t3.medium), slow query and error logs exported, Enhanced Monitoring 60 s, Performance/Database Insights |
| Central logs | 5 named log groups, each streamed by a subscription filter to Firehose `cap6-logs-to-s3` then S3 (GZIP) |
| Alarms | `cap6-ecs-cpu-high` (> 80 %), `cap6-alb-5xx-rate` (> 5 %), `cap6-app-error-count` (> 10 in 5 min) |
| Automation | EventBridge rules on alarm state change: restart ECS (Lambda), tag EC2 `investigate=true` (Lambda), email (SNS) |
| Dashboard | `Cap6-Observability`: alarm overview, ALB, ECS, EC2 agent, RDS, ErrorCount, Insights widgets |
| Audit | 5 saved Logs Insights queries, X-Ray tracing with 100 % sampling on `/api/*` |

## Design decisions

* Alarms carry no actions. EventBridge owns the reaction, so one alarm can fan out to several targets and each rule is testable on its own.
* ALB 5xx alarm is a rate, not a count: `IF(req >= 10, 100*(target5xx+elb5xx)/req, 0)`. The 10-request floor stops one failed request at idle from reading 100 %.
* ErrorCount is a JSON metric filter (`$.level = "ERROR"`) on `/cap6/app`, so the alarm depends on the app's own log contract.
* Restart Lambda skips when a deployment is already running, which prevents a restart loop while the alarm stays in ALARM.
* Tag Lambda is limited by IAM condition `ec2:ResourceTag/Tier = web`.
* RDS is db.t3.medium because Database Insights is not supported on micro or small classes.
* DB is in isolated subnets with no NAT. Web and app tiers sit in public subnets (no NAT, to save cost) and are locked down by security groups.
* Fixed resource names and 1-week retention keep the demo cheap and teardown clean.

## Deploy (CloudShell, us-east-1)

```bash
git clone https://github.com/GIOVESS/aws-capstone-six.git && cd aws-capstone-six/infrastructure
npm ci --omit=dev
export ALERT_EMAIL=you@example.com
npx cdk bootstrap            # once per account/region; skip if CDKToolkit exists
npx cdk deploy Cap6Observability --require-approval never
```

Confirm the SNS subscription email. Then `./scripts/status.sh` from the repo root.

## Failure test

```bash
./scripts/chaos.sh all       # baseline, then errors + slow queries + CPU burn together, then recovery
./scripts/chaos.sh watch     # in a second tab
./scripts/evidence.sh        # alarm history, Lambda logs, ECS events, EC2 tags, S3 objects, traces, query
```

## Tests

```bash
cd infrastructure && npm test            # 22 CDK assertions
cd app && python -m pytest tests         # 11 app tests
cd lambdas && python -m pytest tests     # 5 remediation tests
```

## Evidence

Screenshots go in `docs/screenshots/` (see `docs/REPORT.md` for observed results).

## Teardown

```bash
./scripts/teardown.sh
```

Cost while running is about $0.17/hour.
