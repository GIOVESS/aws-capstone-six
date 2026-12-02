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

| Alarm | Trigger used | Action | Result |
|---|---|---|---|
| cap6-app-error-count | `/api/error?n=3` burst | restart ECS, tag EC2, SNS | TO FILL |
| cap6-alb-5xx-rate | `/api/error` and `/api/slow` 500s | tag EC2, SNS | TO FILL |
| cap6-ecs-cpu-high | `/api/burn?seconds=50` parallel | restart ECS, SNS | TO FILL |

Evidence: `docs/screenshots/` and the output of `scripts/evidence.sh`.

## 4. Lessons learned

* The X-Ray SDK logs "cannot find the current segment" at ERROR level when tracing is idle. That would have inflated ErrorCount, so the SDK is set to ignore missing context.
* A raw 5xx count alarm is noisy at low traffic. A rate with a minimum request floor is stable.
* Alarms with direct actions cannot fan out cleanly. Routing through EventBridge gave one pattern per alarm and independent targets.
* Database Insights needs db.t3.medium or larger.
* Restart remediation needs a guard against an in-flight deployment.

## 5. Improvements

* Replace the CPU restart with target-tracking autoscaling and keep the restart for the error alarm only.
* Add anomaly-detection alarms and a composite alarm to reduce paging noise.
* Query archived logs in S3 with Athena and a Glue table.
* Cross-account log centralization and a metric math SLO burn-rate alarm.
* Add a runbook link and severity to each SNS message through an input transformer.
