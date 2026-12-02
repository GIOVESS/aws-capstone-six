"""The app tier: a small shop API plus endpoints that create the failures the monitoring has to catch.

  GET  /health                  liveness for the ALB (no database call)
  GET  /api/info                version and task id
  GET  /api/products            read from MySQL
  GET  /api/orders              last 10 orders
  POST /api/orders              insert an order
  GET  /api/error?n=N           log N ERROR lines and return 500 (drives ErrorCount and the ALB 5xx rate)
  GET  /api/slow?seconds=S      run SELECT SLEEP(S); above the DB read timeout it fails with 500
  GET  /api/burn?seconds=S      spin the CPU for S seconds (drives the ECS CPU alarm)
"""
import logging
import os
import socket
import time

import pymysql
from flask import Flask, jsonify, request
from werkzeug.exceptions import HTTPException

from . import db, logging_setup, tracing
from .settings import Settings

log = logging.getLogger("app")


class SimulatedError(RuntimeError):
    """Raised on purpose by /api/error."""


def _bounded(name: str, default: float, low: float, high: float) -> float:
    try:
        value = float(request.args.get(name, default))
    except ValueError:
        value = default
    return max(low, min(high, value))


def create_app(settings: Settings = None, init_schema: bool = True) -> Flask:
    logging_setup.configure()
    settings = settings or Settings.from_env()
    app = Flask(__name__)
    app.config["SETTINGS"] = settings
    tracing.init(app, settings.xray_enabled)
    if init_schema:
        db.ensure_schema(settings)

    task_id = os.environ.get("HOSTNAME", socket.gethostname())

    @app.before_request
    def _start():
        request.environ["cap6.start"] = time.perf_counter()

    @app.after_request
    def _log_request(resp):
        if request.path != "/health":  # health checks arrive every few seconds from two AZs
            started = request.environ.get("cap6.start", time.perf_counter())
            log.info("request", extra={"fields": {
                "method": request.method, "path": request.path, "status": resp.status_code,
                "duration_ms": round((time.perf_counter() - started) * 1000, 1),
                "trace_id": tracing.current_trace_id(),
            }})
        return resp

    @app.errorhandler(Exception)
    def _unhandled(exc):
        if isinstance(exc, HTTPException):
            return exc
        log.error("unhandled exception", exc_info=exc, extra={"fields": {"path": request.path, "trace_id": tracing.current_trace_id()}})
        return jsonify(error="internal error"), 500

    @app.get("/health")
    def health():
        return jsonify(status="ok")

    @app.get("/api/info")
    def info():
        return jsonify(service="cap6-app", version=settings.version, task=task_id)

    @app.get("/api/products")
    def products():
        with db.connection(settings) as conn, conn.cursor() as cur:
            cur.execute("SELECT id, name, price FROM products ORDER BY id")
            rows = cur.fetchall()
        return jsonify(products=[{"id": r["id"], "name": r["name"], "price": float(r["price"])} for r in rows])

    @app.get("/api/orders")
    def list_orders():
        with db.connection(settings) as conn, conn.cursor() as cur:
            cur.execute("SELECT id, customer, total, created_at FROM orders ORDER BY id DESC LIMIT 10")
            rows = cur.fetchall()
        return jsonify(orders=[{"id": r["id"], "customer": r["customer"], "total": float(r["total"]), "created_at": str(r["created_at"])} for r in rows])

    @app.post("/api/orders")
    def create_order():
        body = request.get_json(silent=True) or {}
        customer = str(body.get("customer", "")).strip()[:80]
        try:
            total = round(float(body.get("total", 0)), 2)
        except (TypeError, ValueError):
            total = 0
        if not customer or total <= 0:
            return jsonify(error="customer and a positive total are required"), 400
        with db.connection(settings) as conn, conn.cursor() as cur:
            cur.execute("INSERT INTO orders (customer, total) VALUES (%s, %s)", (customer, total))
            order_id = cur.lastrowid
        return jsonify(id=order_id), 201

    @app.get("/api/error")
    def error():
        n = int(_bounded("n", 1, 1, 50))
        for i in range(n - 1):
            log.error("simulated application error", extra={"fields": {"path": request.path, "seq": i + 1}})
        raise SimulatedError("simulated application error")

    @app.get("/api/slow")
    def slow():
        seconds = _bounded("seconds", 3, 0, 10)
        try:
            with db.connection(settings) as conn, conn.cursor() as cur:
                cur.execute("SELECT SLEEP(%s) AS slept", (seconds,))
                cur.fetchall()
        except pymysql.err.OperationalError as exc:
            # The client gave up, the server still finishes the query and records it in the slow query log.
            log.error("database timeout", extra={"fields": {"path": request.path, "seconds": seconds, "error": str(exc), "trace_id": tracing.current_trace_id()}})
            return jsonify(error="database timeout"), 500
        return jsonify(slept=seconds)

    @app.get("/api/burn")
    def burn():
        seconds = _bounded("seconds", 30, 1, 55)  # the ALB idle timeout is 60 s
        deadline = time.perf_counter() + seconds
        spins = 0
        while time.perf_counter() < deadline:
            spins += sum(i * i for i in range(2000))
        return jsonify(burned=seconds)

    return app
