#!/usr/bin/env bash
# Run the saved error-spike query (cap6/app-error-spikes) over the last N minutes (default 60).
source "$(dirname "$0")/lib.sh"
MIN="${1:-60}"
Q=$(aws logs describe-query-definitions --query-definition-name-prefix "cap6/app-error-spikes" \
  --query 'queryDefinitions[0].queryString' --output text)
say "query: $Q"
ID=$(aws logs start-query --log-group-name /cap6/app \
  --start-time $(date -d "-$MIN min" +%s) --end-time $(date +%s) --query-string "$Q" --query queryId --output text)
for _ in $(seq 30); do
  S=$(aws logs get-query-results --query-id "$ID" --query status --output text)
  [ "$S" = "Complete" ] && break; sleep 2
done
aws logs get-query-results --query-id "$ID" \
  --query 'results[*][?field!=`@ptr`].[field,value]' --output json | python3 -c '
import json,sys
for row in json.load(sys.stdin): print("  ".join(f"{k}={v}" for k,v in row))'
