#!/usr/bin/env bash
# Mock failure test. Usage: chaos.sh {traffic|errors|slow|cpu|all|watch}
#   traffic  60 s of healthy requests (baseline for the dashboard)
#   errors   120 ERROR log lines and HTTP 500s  -> ErrorCount > 10 and ALB 5xx rate > 5%
#   slow     DB queries slower than the 2 s read timeout -> 500s plus slow query log entries
#   cpu      CPU spin on the Fargate tasks for about 4 minutes -> ECS CPU > 80%
#   all      traffic, then errors + slow + cpu together, then watch
#   watch    poll alarm states every 20 s until Ctrl-C
source "$(dirname "$0")/lib.sh"
ALB=$(out AlbDnsName)
URL="http://$ALB"

traffic() {
  say "baseline traffic for 60 s"
  end=$((SECONDS+60))
  while [ $SECONDS -lt $end ]; do
    for p in /api/products /api/info /; do curl -s -o /dev/null "$URL$p" & done
    wait; sleep 1
  done
}

errors() {
  say "error burst: 40 rounds of 5 parallel /api/error?n=3 calls"
  for _ in $(seq 40); do
    for _ in 1 2 3 4 5; do curl -s -o /dev/null "$URL/api/error?n=3" & done
    wait; sleep 1
  done
}

slow() {
  say "slow queries: 30 rounds of 4 parallel /api/slow?seconds=3"
  for _ in $(seq 30); do
    for _ in 1 2 3 4; do curl -s -o /dev/null --max-time 10 "$URL/api/slow?seconds=3" & done
    wait; sleep 1
  done
}

cpu() {
  say "CPU burn: 5 rounds of 8 parallel 50 s spins"
  for _ in $(seq 5); do
    for _ in $(seq 8); do curl -s -o /dev/null --max-time 60 "$URL/api/burn?seconds=50" & done
    wait
  done
}

watch_alarms() {
  while true; do say "alarm states"; alarm_states; sleep 20; done
}

case "${1:-}" in
  traffic) traffic ;;
  errors) errors ;;
  slow) slow ;;
  cpu) cpu ;;
  watch) watch_alarms ;;
  all)
    echo "$(stamp)" > /tmp/cap6_chaos_start
    traffic
    say "incident window starts"
    errors & slow & cpu & wait
    say "incident window ends; recovery traffic for 120 s"
    end=$((SECONDS+120)); while [ $SECONDS -lt $end ]; do curl -s -o /dev/null "$URL/api/products"; sleep 1; done
    alarm_states
    say "run ./scripts/evidence.sh next"
    ;;
  *) sed -n '2,9p' "$0"; exit 1 ;;
esac
