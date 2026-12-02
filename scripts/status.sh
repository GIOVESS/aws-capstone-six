#!/usr/bin/env bash
# One-screen health summary of the platform.
source "$(dirname "$0")/lib.sh"
ALB=$(out AlbDnsName); CLUSTER=$(out ClusterName); SVC=$(out AppServiceName); DB=$(out DbInstanceId); ASG=$(out AsgName)
say "Alarms"; alarm_states
say "ECS service"
aws ecs describe-services --cluster "$CLUSTER" --services "$SVC" \
  --query 'services[0].{desired:desiredCount,running:runningCount,deployments:length(deployments)}' --output table
say "ASG instances"
aws autoscaling describe-auto-scaling-groups --auto-scaling-group-names "$ASG" \
  --query 'AutoScalingGroups[0].Instances[].[InstanceId,AvailabilityZone,HealthStatus,LifecycleState]' --output text | column -t
say "RDS"
aws rds describe-db-instances --db-instance-identifier "$DB" \
  --query 'DBInstances[0].[DBInstanceStatus,DBInstanceClass,PerformanceInsightsEnabled,MonitoringInterval]' --output text
say "HTTP checks"
for p in / /health /api/info /api/products; do
  printf '%-14s %s\n' "$p" "$(curl -s -o /dev/null -w '%{http_code}' "http://$ALB$p")"
done
