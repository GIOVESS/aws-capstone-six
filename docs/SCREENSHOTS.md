# Screenshot guide

Save each image in `docs/screenshots/` with exactly this name (png). Times are UTC; the console may show Nairobi time (UTC+3), so set the time zone to UTC in the time picker.

Incident window of the recorded run: 2026-12-02 17:12 to 17:22 UTC.

| File | How to capture |
|---|---|
| `01-dashboard-incident-window.png` | CloudWatch > Dashboards > Cap6-Observability. Top right: Custom > Absolute, start 2026-12-02 17:00, end 17:30, switch to UTC. Capture the whole page. Scroll and capture a second image only if widgets are cut off, name it 01b-... |
| `02-alarms-list.png` | CloudWatch > Alarms > All alarms. Capture the three cap6 alarms with their state and Last state update columns. |
| `03-alarm-history-error-count.png` | Open cap6-app-error-count > History tab. Capture the OK -> ALARM -> OK rows around 17:13 and 17:20. |
| `04-alarm-history-alb-5xx.png` | Open cap6-alb-5xx-rate > History tab. Capture rows around 17:15 and 17:18. |
| `05-alarm-history-ecs-cpu.png` | Open cap6-ecs-cpu-high > History tab. Capture rows around 17:19 and 17:20. |
| `06-eventbridge-rules.png` | EventBridge > Rules (default bus). Capture the list of cap6 rules (4). |
| `07-eventbridge-rule-detail.png` | Open the rule for cap6-app-error-count. Capture the Event pattern and the Targets tab (3 targets). |
| `08-lambda-restart-logs.png` | CloudWatch > Log groups > /aws/lambda/cap6-restart-ecs > latest streams. Capture the forced_new_deployment lines at 17:13 and 17:19. |
| `09-lambda-tag-logs.png` | Log group /aws/lambda/cap6-tag-ec2. Capture the tagged lines at 17:13 and 17:15. |
| `10-ecs-service-events.png` | ECS > Clusters > the Cap6 cluster > app service > Events tab. Capture the stopped tasks, draining and steady state messages. |
| `11-ec2-investigate-tags.png` | EC2 > Instances > open one web instance > Tags tab. Capture investigate, investigate-alarm and investigate-at. |
| `12-xray-trace-map.png` | CloudWatch > X-Ray traces > Service map, range 17:00-17:30 UTC. Capture the map with the app node. |
| `13-xray-trace-fault.png` | X-Ray traces > Traces, filter: responsetime > 0 or http.status = 500. Capture the list with /api/error faults, then open one trace and capture its timeline as 13b-... |
| `14-rds-performance-insights.png` | RDS > cap6-db > Monitoring tab > Database Insights or Performance Insights, range 17:00-17:30 UTC. Capture DB load and the Top SQL table showing SELECT SLEEP. |
| `15-rds-enhanced-monitoring.png` | RDS > cap6-db > Monitoring > Enhanced monitoring (OS metrics). Capture CPU, memory and load graphs. |
| `16-logs-insights-error-spikes.png` | CloudWatch > Logs Insights > Saved queries > cap6/app-error-spikes > Run, range 17:00-17:30 UTC. Capture the query and the three result rows (30, 598, 83). |
| `17-logs-insights-saved-queries.png` | Logs Insights > Saved queries panel. Capture the five cap6/ queries. |
| `18-log-groups.png` | CloudWatch > Log groups, filter cap6 and /aws/rds/instance/cap6-db. Capture the five groups with retention. |
| `19-s3-firehose-archive.png` | S3 > the cap6observability-loggingarchive bucket > logs/2026/12/02/. Capture the object list. |
| `20-cwagent-metrics.png` | CloudWatch > Metrics > All > CWAgent > AutoScalingGroupName. Select cpu_usage_user, mem_used_percent, disk_used_percent. Capture the graph. |
| `21-sns-alert-email.png` | Gmail: open an alarm email from AWS Notifications (subject starts ALARM or contains cap6). Capture it with the alarm name visible. |
