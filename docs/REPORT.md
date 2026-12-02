# Capstone 6 Report: Observability-as-a-Service

## 1. Design

A three-tier app (ALB, EC2 web ASG, ECS Fargate API, RDS MySQL) is instrumented end to end.
Logs from five sources land in named CloudWatch log groups and are streamed by subscription filters through Firehose to S3.
Metrics come from the CloudWatch Agent (CPU, memory, disk), Container Insights, ALB, and RDS Enhanced Monitoring.
X-Ray traces the API and its MySQL calls. Three alarms feed EventBridge, which triggers Lambda remediation and SNS email.
See `docs/architecture.png`.

## 2. Example query (saved as `cap6/app-error-spikes`)

```
fields @timestamp, level, msg
| filter level = "ERROR"
| stats count(*) as errors by bin(1m) as minute
| sort minute desc
```

Correlation query `cap6/errors-vs-slow-queries` counts app ERROR lines and RDS slow-query entries per minute across both log groups.

## 3. Alarm actions tested

| Alarm | Trigger used | Action | Result (UTC, 2026-12-02) |
|---|---|---|---|
| cap6-app-error-count | `/api/error?n=3` burst, 5 parallel x 40 rounds | restart ECS, tag EC2, SNS | ALARM 17:13:01, restart and tag Lambdas ran at 17:13:03 (2 s), OK 17:20:01 |
| cap6-alb-5xx-rate | `/api/error` and `/api/slow` 500s | tag EC2, SNS | ALARM 17:15:06, tag Lambda ran 17:15:07, both web instances tagged `investigate=true`, OK 17:18:06 |
| cap6-ecs-cpu-high | 8 parallel `/api/burn?seconds=50`, 5 rounds | restart ECS, SNS | ALARM 17:19:05, restart Lambda ran 17:19:06, tasks replaced and steady state 17:22:10, OK 17:20:05 |

Error spike query result: 17:12 = 30 errors, 17:13 = 598, 17:14 = 83. Firehose delivered 45 objects to S3. X-Ray recorded the 500 faults on `/api/error` and a 50 s `/api/burn` trace. The dashboard shows all three alarms crossing their thresholds inside the window.

Evidence: `docs/screenshots/` and the output of `scripts/evidence.sh`.

## 4. Lessons learned

* The X-Ray SDK logs "cannot find the current segment" at ERROR level when tracing is idle. That would have inflated ErrorCount, so the SDK is set to ignore missing context.
* A raw 5xx count alarm is noisy at low traffic. A rate with a minimum request floor is stable.
* Alarms with direct actions cannot fan out cleanly. Routing through EventBridge gave one pattern per alarm and independent targets.
* Database Insights needs db.t3.medium or larger.
* Restart remediation needs a guard against an in-flight deployment.
* The first Insights query failed in production: `sort bin(1m)` is invalid, the binned field needs an alias (`bin(1m) as minute`). Test saved queries by running them, not only by deploying them.
* The CPU alarm entered ALARM about 2 minutes after the burst ended because the 50 s requests were still draining; CloudWatch evaluates with a delay, so a restart can land after the cause has passed.

## 5. Improvements

* Replace the CPU restart with target-tracking autoscaling and keep the restart for the error alarm only.
* Add anomaly-detection alarms and a composite alarm to reduce paging noise.
* Query archived logs in S3 with Athena and a Glue table.
* Cross-account log centralization and a metric math SLO burn-rate alarm.
* Add a runbook link and severity to each SNS message through an input transformer.
