from fastapi import APIRouter, Query

from app.agent import compare
from app.schemas import AgentOut

router = APIRouter(prefix="/api/v1/eval/agent", tags=["agent"])


@router.get("/compare")
def agent_compare(
    view: str | None = Query(default=None),
    agentId: str | None = Query(default=None),
    modelId: str | None = Query(default=None),
    suiteId: str | None = Query(default=None),
) -> AgentOut:
    packed = compare(view=view, agent=agentId, model=modelId, suite=suiteId)
    return AgentOut(report=packed["report"], choices=packed["choices"])
