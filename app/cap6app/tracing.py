"""AWS X-Ray: the Flask middleware creates a segment per request, the pymysql patch adds a subsegment per query.
Segments go to the daemon sidecar at AWS_XRAY_DAEMON_ADDRESS."""
import logging
import os

log = logging.getLogger("tracing")
_enabled = False


def init(app, enabled: bool) -> None:
    global _enabled
    if not enabled:
        log.info("x-ray disabled")
        return
    from aws_xray_sdk.core import patch, xray_recorder
    from aws_xray_sdk.ext.flask.middleware import XRayMiddleware

    # IGNORE_ERROR: work done outside a request (startup schema creation) must not write ERROR lines,
    # because every ERROR line counts towards the ErrorCount alarm.
    xray_recorder.configure(service=os.environ.get("AWS_XRAY_TRACING_NAME", "cap6-app"), context_missing="IGNORE_ERROR")
    patch(["pymysql"], raise_errors=False)
    XRayMiddleware(app, xray_recorder)
    _enabled = True
    log.info("x-ray enabled", extra={"fields": {"daemon": os.environ.get("AWS_XRAY_DAEMON_ADDRESS", "default")}})


def current_trace_id():
    """The trace id of the request being handled, so a log line can be matched to its trace."""
    if not _enabled:
        return None
    try:
        from aws_xray_sdk.core import xray_recorder
        entity = xray_recorder.get_trace_entity()
        return getattr(entity, "trace_id", None)
    except Exception:  # no active segment
        return None
