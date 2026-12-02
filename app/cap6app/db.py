"""MySQL access. A short-lived connection per request keeps the demo simple and makes every query a visible X-Ray subsegment."""
import logging
import time
from contextlib import contextmanager

import pymysql
import pymysql.cursors

from .settings import Settings

log = logging.getLogger("db")

SCHEMA = [
    """CREATE TABLE IF NOT EXISTS products (
         id INT PRIMARY KEY,
         name VARCHAR(80) NOT NULL,
         price DECIMAL(8,2) NOT NULL
       )""",
    """CREATE TABLE IF NOT EXISTS orders (
         id BIGINT AUTO_INCREMENT PRIMARY KEY,
         customer VARCHAR(80) NOT NULL,
         total DECIMAL(10,2) NOT NULL,
         created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
       )""",
]
SEED = [(1, "Kikoy towel", 12.50), (2, "Sisal basket", 18.00), (3, "Maasai shuka", 24.90),
        (4, "Kenyan coffee 1kg", 15.75), (5, "Soapstone bowl", 9.40), (6, "Beaded sandals", 21.10)]


@contextmanager
def connection(settings: Settings, read_timeout: float = None):
    conn = pymysql.connect(  # attribute lookup at call time so the X-Ray patch applies
        host=settings.db_host, port=settings.db_port, user=settings.db_user, password=settings.db_password,
        database=settings.db_name, connect_timeout=5,
        read_timeout=read_timeout if read_timeout is not None else settings.db_read_timeout,
        autocommit=True, cursorclass=pymysql.cursors.DictCursor,
    )
    try:
        yield conn
    finally:
        conn.close()


def ensure_schema(settings: Settings, attempts: int = 30, delay: float = 4.0) -> None:
    """Create the tables and seed the catalogue. Retries while the database is still starting."""
    for attempt in range(1, attempts + 1):
        try:
            with connection(settings, read_timeout=30) as conn, conn.cursor() as cur:
                for ddl in SCHEMA:
                    cur.execute(ddl)
                cur.executemany("INSERT IGNORE INTO products (id, name, price) VALUES (%s, %s, %s)", SEED)
            log.info("schema ready", extra={"fields": {"attempt": attempt}})
            return
        except pymysql.MySQLError as exc:
            log.warning("database not ready", extra={"fields": {"attempt": attempt, "error": str(exc)}})
            time.sleep(delay)
    raise RuntimeError("database never became ready")
