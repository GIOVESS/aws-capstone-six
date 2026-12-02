import importlib.util
import os
import pathlib
import sys
from unittest import mock

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[1]
os.environ.setdefault("AWS_DEFAULT_REGION", "us-east-1")


def load(name):
    spec = importlib.util.spec_from_file_location(name, ROOT / name / "handler.py")
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


EVENT = {"time": "2026-12-02T10:00:00Z", "detail": {"alarmName": "cap6-ecs-cpu-high", "state": {"value": "ALARM"}}}


@pytest.fixture
def restart(monkeypatch):
    monkeypatch.setenv("CLUSTER", "c")
    monkeypatch.setenv("SERVICE", "s")
    mod = load("restart_ecs")
    mod.ecs = mock.Mock()
    return mod


@pytest.fixture
def tag(monkeypatch):
    for k, v in {"TARGET_TAG_KEY": "Tier", "TARGET_TAG_VALUE": "web", "TAG_KEY": "investigate", "TAG_VALUE": "true"}.items():
        monkeypatch.setenv(k, v)
    mod = load("tag_ec2")
    mod.ec2 = mock.Mock()
    return mod


def test_restart_forces_new_deployment(restart):
    restart.ecs.describe_services.return_value = {"services": [{"deployments": [{}]}]}
    assert restart.lambda_handler(EVENT, None)["restarted"] is True
    restart.ecs.update_service.assert_called_once_with(cluster="c", service="s", forceNewDeployment=True)


def test_restart_skips_when_deployment_running(restart):
    restart.ecs.describe_services.return_value = {"services": [{"deployments": [{}, {}]}]}
    assert restart.lambda_handler(EVENT, None)["restarted"] is False
    restart.ecs.update_service.assert_not_called()


def test_restart_fails_loudly_when_service_missing(restart):
    restart.ecs.describe_services.return_value = {"services": []}
    with pytest.raises(RuntimeError):
        restart.lambda_handler(EVENT, None)


def test_tag_sets_investigate_on_web_instances(tag):
    tag.ec2.get_paginator.return_value.paginate.return_value = [{"Reservations": [{"Instances": [{"InstanceId": "i-1"}, {"InstanceId": "i-2"}]}]}]
    res = tag.lambda_handler(EVENT, None)
    assert res["tagged"] == ["i-1", "i-2"]
    tags = {t["Key"]: t["Value"] for t in tag.ec2.create_tags.call_args.kwargs["Tags"]}
    assert tags == {"investigate": "true", "investigate-alarm": "cap6-ecs-cpu-high", "investigate-at": "2026-12-02T10:00:00Z"}


def test_tag_noop_without_instances(tag):
    tag.ec2.get_paginator.return_value.paginate.return_value = [{"Reservations": []}]
    assert tag.lambda_handler(EVENT, None) == {"tagged": []}
    tag.ec2.create_tags.assert_not_called()
