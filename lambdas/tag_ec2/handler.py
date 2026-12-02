"""Remediation: tag the web-tier EC2 instances with investigate=true when an alarm fires.

The tag marks the instances for an engineer to look at (and can drive a SSM or Config rule later).
The alarm name and time are written next to it so the reason is visible in the console.
"""
import json
import logging
import os

import boto3

logger = logging.getLogger()
logger.setLevel(logging.INFO)

ec2 = boto3.client("ec2")


def _find_instances(tag_key: str, tag_value: str) -> list:
    paginator = ec2.get_paginator("describe_instances")
    ids = []
    for page in paginator.paginate(Filters=[
        {"Name": f"tag:{tag_key}", "Values": [tag_value]},
        {"Name": "instance-state-name", "Values": ["pending", "running"]},
    ]):
        for reservation in page["Reservations"]:
            ids.extend(i["InstanceId"] for i in reservation["Instances"])
    return ids


def lambda_handler(event, _context):
    detail = event.get("detail") or {}
    alarm = detail.get("alarmName", "unknown")
    when = event.get("time", "")

    instance_ids = _find_instances(os.environ["TARGET_TAG_KEY"], os.environ["TARGET_TAG_VALUE"])
    if not instance_ids:
        logger.warning(json.dumps({"action": "tag", "result": "no_instances", "alarm": alarm}))
        return {"tagged": []}

    ec2.create_tags(
        Resources=instance_ids,
        Tags=[
            {"Key": os.environ["TAG_KEY"], "Value": os.environ["TAG_VALUE"]},
            {"Key": "investigate-alarm", "Value": alarm[:250]},
            {"Key": "investigate-at", "Value": when[:250]},
        ],
    )
    logger.info(json.dumps({"action": "tag", "result": "tagged", "alarm": alarm, "instances": instance_ids}))
    return {"tagged": instance_ids, "alarm": alarm}
