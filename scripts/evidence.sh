#!/usr/bin/env bash
# Collect proof that alarms fired and remediation ran. Run after chaos.sh all.
source "$(dirname "$0")/lib.sh"
CLUSTER=$(out ClusterName); SVC=$(out AppServiceName); BUCKET=$(out ArchiveBucket)
START=$(date -u -d "-60 min" +%Y-%m-%dT%H:%M:%SZ)

say "1. Alarm history (state changes)"
for a in "${ALARMS[@]}"; do
  echo "-- $a"
  aws cloudwatch describe-alarm-history --alarm-name "$a" --history-item-type StateUpdate --start-date "$START" \
    --query 'AlarmHistoryItems[].[Timestamp,HistorySummary]' --output text | head -6
done

say "2. Restart Lambda logs"
aws logs filter-log-events --log-group-name /aws/lambda/cap6-restart-ecs --start-time $(date -d "-60 min" +%s000) \
  --query 'events[].message' --output text | grep -E '"action"' | head -10 || true

say "3. Tag Lambda logs"
aws logs filter-log-events --log-group-name /aws/lambda/cap6-tag-ec2 --start-time $(date -d "-60 min" +%s000) \
  --query 'events[].message' --output text | grep -E '"action"' | head -10 || true

say "4. ECS service events"
aws ecs describe-services --cluster "$CLUSTER" --services "$SVC" \
  --query 'services[0].events[:8].[createdAt,message]' --output text

say "5. EC2 instances tagged investigate"
aws ec2 describe-instances --filters Name=tag:investigate,Values=true Name=instance-state-name,Values=running \
  --query 'Reservations[].Instances[].[InstanceId,Tags[?starts_with(Key,`investigate`)].[Key,Value]|[]]' --output json

say "6. Firehose archive in S3"
aws s3 ls "s3://$BUCKET/" --recursive | tail -8
echo "objects: $(aws s3 ls "s3://$BUCKET/" --recursive | wc -l)"

say "7. X-Ray traces (last 30 min)"
aws xray get-trace-summaries --start-time $(date -d "-30 min" +%s) --end-time $(date +%s) \
  --query 'TraceSummaries[:5].[Id,Duration,Http.HttpStatus,Http.HttpURL,HasFault,HasError]' --output text || true

say "8. Error spike query"
"$(dirname "$0")/insights.sh" 60
