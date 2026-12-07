from typing import Any

from fastapi import APIRouter

from app.ingest import apply
from app.schemas import IngestOut

router = APIRouter(prefix="/api/v1/eval", tags=["ingest"])


@router.post("/ingest")
def ingest_post(body: dict[str, Any]) -> IngestOut:
    return IngestOut.model_validate(apply(body))
