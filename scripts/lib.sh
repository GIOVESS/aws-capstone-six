#!/usr/bin/env bash
# Shared helpers. Source this file; do not run it.
set -euo pipefail

export AWS_DEFAULT_REGION="${AWS_DEFAULT_REGION:-us-east-1}"
STACK="${STACK:-Cap6Observability}"

# out KEY -> value of a CloudFormation output
out() {
  aws cloudformation describe-stacks --stack-name "$STACK" \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue | [0]" --output text
}

stamp() { date -u +"%Y-%m-%dT%H:%M:%SZ"; }
say() { printf '[%s] %s\n' "$(stamp)" "$*"; }

ALARMS=(cap6-ecs-cpu-high cap6-alb-5xx-rate cap6-app-error-count)

alarm_states() {
  aws cloudwatch describe-alarms --alarm-names "${ALARMS[@]}" \
    --query 'MetricAlarms[].[AlarmName,StateValue]' --output text | column -t
}
