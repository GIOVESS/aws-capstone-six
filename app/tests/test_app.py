import json
import logging
from contextlib import contextmanager

import pymysql
import pytest

from cap6app import db
from cap6app.main import create_app
from cap6app.settings import Settings


class FakeCursor:
    def __init__(self, conn):
        self.conn = conn
        self.lastrowid = 7

    def execute(self, sql, args=None):
        self.conn.executed.append((sql, args))
        if self.conn.raise_on and self.conn.raise_on in sql:
            raise pymysql.err.OperationalError(2013, "Lost connection to MySQL server during query (timed out)")

    def fetchall(self):
        sql = self.conn.executed[-1][0]
        if "FROM products" in sql:
            return [{"id": 1, "name": "Kikoy towel", "price": 12.5}]
        if "FROM orders" in sql:
            return [{"id": 2, "customer": "a", "total": 5, "created_at": "2026-01-01"}]
        return []

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


class FakeConn:
    def __init__(self, raise_on=None):
        self.executed = []
        self.raise_on = raise_on

    def cursor(self):
        return FakeCursor(self)

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


@pytest.fixture
def conn(monkeypatch):
    fake = FakeConn()

    @contextmanager
    def fake_connection(settings, read_timeout=None):
        yield fake

    monkeypatch.setattr(db, "connection", fake_connection)
    return fake


@pytest.fixture
def client(conn, capsys):  # capsys first: the JSON log handler binds to the stdout that exists when the app is created
    settings = Settings(db_host="x", db_port=3306, db_name="shop", db_user="u", db_password="p",
                        db_read_timeout=2, version="test", xray_enabled=False)
    app = create_app(settings, init_schema=False)
    app.testing = False  # keep the real error handler
    return app.test_client()


def test_health_does_not_touch_the_database(client, conn):
    assert client.get("/health").get_json() == {"status": "ok"}
    assert conn.executed == []


def test_info_reports_version(client):
    body = client.get("/api/info").get_json()
    assert body["service"] == "cap6-app" and body["version"] == "test"


def test_products_come_from_the_database(client):
    body = client.get("/api/products").get_json()
    assert body["products"][0]["name"] == "Kikoy towel"


def test_create_order_validates_input(client):
    assert client.post("/api/orders", json={"customer": "", "total": 5}).status_code == 400
    assert client.post("/api/orders", json={"customer": "a", "total": -1}).status_code == 400


def test_create_order_inserts(client, conn):
    resp = client.post("/api/orders", json={"customer": "ann", "total": 19.99})
    assert resp.status_code == 201 and resp.get_json() == {"id": 7}
    assert "INSERT INTO orders" in conn.executed[-1][0]


def test_error_endpoint_returns_500_and_logs_n_error_lines(client, capsys):
    resp = client.get("/api/error?n=4")
    assert resp.status_code == 500
    lines = [json.loads(l) for l in capsys.readouterr().out.splitlines() if l.startswith("{")]
    assert sum(1 for l in lines if l["level"] == "ERROR") == 4


def test_unknown_route_is_404_not_an_error(client, capsys):
    assert client.get("/nope").status_code == 404
    lines = [json.loads(l) for l in capsys.readouterr().out.splitlines() if l.startswith("{")]
    assert not any(l["level"] == "ERROR" for l in lines)


def test_slow_query_timeout_returns_500_and_logs_error(client, conn, capsys):
    conn.raise_on = "SLEEP"
    resp = client.get("/api/slow?seconds=3")
    assert resp.status_code == 500
    lines = [json.loads(l) for l in capsys.readouterr().out.splitlines() if l.startswith("{")]
    assert any(l["level"] == "ERROR" and l["msg"] == "database timeout" for l in lines)


def test_slow_query_within_timeout_succeeds(client):
    assert client.get("/api/slow?seconds=0.1").get_json() == {"slept": 0.1}


def test_burn_is_bounded_and_returns(client):
    assert client.get("/api/burn?seconds=1").get_json() == {"burned": 1.0}


def test_requests_are_logged_as_json_with_status_and_duration(client, capsys):
    client.get("/api/info")
    lines = [json.loads(l) for l in capsys.readouterr().out.splitlines() if l.startswith("{")]
    req = [l for l in lines if l["msg"] == "request"][-1]
    assert req["status"] == 200 and req["path"] == "/api/info" and "duration_ms" in req
