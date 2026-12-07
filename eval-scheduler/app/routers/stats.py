from fastapi import APIRouter

from app.services.metrics import mock

router = APIRouter(tags=["metrics"])


@router.get("/api/session-stats")
def session_stats(sessionId: str | None = None) -> dict:
    if not sessionId:
        return {"returnCode": "ERR0001", "errorMsg": "sessionId is required", "body": None}
    return {"returnCode": "SUC0000", "errorMsg": None, "body": mock(sessionId)}
