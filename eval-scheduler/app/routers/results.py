from fastapi import APIRouter, HTTPException, Query

from app import store
from app.report import build
from app.schemas import Result

router = APIRouter(prefix="/api/v1/eval/results", tags=["results"])


@router.get("")
def results(jobId: str | None = Query(default=None)) -> Result:
    if jobId:
        job = store.get_job(jobId)
        if job is None:
            raise HTTPException(404, {"ok": False, "message": "not found"})
        if job.suite == "domain":
            return Result(
                jobId=job.id,
                suite=job.suite,
                createdAt=job.createdAt,
                runs=store.list_runs(job.id),
            )
        if job.suite != "builtin":
            raise HTTPException(501, {"ok": False, "message": f"{job.suite} results are not implemented"})
        packed = build(job.id)
        return Result(
            jobId=job.id,
            suite="builtin",
            createdAt=packed["createdAt"] if packed else job.createdAt,
            report=packed,
        )
    packed = build()
    if packed is None:
        return Result(suite="builtin")
    return Result(
        jobId=packed["jobId"],
        suite="builtin",
        createdAt=packed["createdAt"],
        report=packed,
    )
