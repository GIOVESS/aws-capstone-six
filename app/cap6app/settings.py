import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Settings:
    db_host: str
    db_port: int
    db_name: str
    db_user: str
    db_password: str
    db_read_timeout: float
    version: str
    xray_enabled: bool

    @classmethod
    def from_env(cls) -> "Settings":
        return cls(
            db_host=os.environ.get("DB_HOST", "localhost"),
            db_port=int(os.environ.get("DB_PORT", "3306")),
            db_name=os.environ.get("DB_NAME", "shop"),
            db_user=os.environ.get("DB_USER", "root"),
            db_password=os.environ.get("DB_PASSWORD", ""),
            db_read_timeout=float(os.environ.get("DB_READ_TIMEOUT", "2")),
            version=os.environ.get("APP_VERSION", "dev"),
            xray_enabled=os.environ.get("XRAY_ENABLED", "true").lower() == "true",
        )
