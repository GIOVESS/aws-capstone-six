#!/usr/bin/env bash
# Destroy the stack and verify nothing billable is left.
source "$(dirname "$0")/lib.sh"
cd "$(dirname "$0")/../infrastructure"
: "${ALERT_EMAIL:=teardown@example.com}"; export ALERT_EMAIL
say "destroying $STACK"
npx cdk destroy "$STACK" --force
say "verifying leftovers"
aws cloudformation describe-stacks --stack-name "$STACK" 2>&1 | grep -q "does not exist" && echo "stack: gone"
echo "log groups:"; aws logs describe-log-groups --log-group-name-prefix /cap6 --query 'logGroups[].logGroupName' --output text
aws logs describe-log-groups --log-group-name-prefix /aws/rds/instance/cap6-db --query 'logGroups[].logGroupName' --output text
aws logs describe-log-groups --log-group-name-prefix RDSOSMetrics --query 'logGroups[].logGroupName' --output text
echo "rds:"; aws rds describe-db-instances --query "DBInstances[?DBInstanceIdentifier=='cap6-db'].DBInstanceIdentifier" --output text
echo "Delete any log groups listed above that remain:"
echo "  aws logs delete-log-group --log-group-name NAME"
