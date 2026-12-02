"""Remediation: restart the tasks of an ECS service by forcing a new deployment.

Triggered by EventBridge when a CloudWatch alarm enters ALARM. A rolling deployment replaces the tasks
(minimumHealthyPercent 100 keeps the old ones serving until the new ones are healthy), so users see no gap.
If a deployment is already running the function does nothing, which stops an alarm that stays in ALARM
from causing a restart loop.
"""
import json
import logging
import os

import boto3

logger = logging.getLogger()
logger.setLevel(logging.INFO)

ecs = boto3.client("ecs")


def _alarm_name(event: dict) -> str:
    return (event.get("detail") or {}).get("alarmName", "unknown")


def lambda_handler(event, _context):
    cluster = os.environ["CLUSTER"]
    service = os.environ["SERVICE"]
    alarm = _alarm_name(event)

    described = ecs.describe_services(cluster=cluster, services=[service])
    services = described.get("services", [])
    if not services:
        logger.error(json.dumps({"action": "restart", "result": "service_not_found", "service": service}))
        raise RuntimeError(f"service {service} not found in cluster {cluster}")

    deployments = services[0].get("deployments", [])
    if len(deployments) > 1:
        logger.info(json.dumps({"action": "restart", "result": "skipped_deployment_in_progress",
                                "alarm": alarm, "service": service, "deployments": len(deployments)}))
        return {"restarted": False, "reason": "deployment already in progress"}

    ecs.update_service(cluster=cluster, service=service, forceNewDeployment=True)
    logger.info(json.dumps({"action": "restart", "result": "forced_new_deployment",
                            "alarm": alarm, "cluster": cluster, "service": service}))
    return {"restarted": True, "alarm": alarm, "service": service}
