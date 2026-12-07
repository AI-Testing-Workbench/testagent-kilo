from fastapi import APIRouter, HTTPException, Query

from app import store
from app.schemas import JobCreate, JobList, JobLog, JobOne, JobResult, RunList, SetKind
from app.services import scheduler
from app.trace import read

router = APIRouter(prefix="/api/v1/eval/jobs", tags=["jobs"])


@router.post("", status_code=201)
async def create_job(body: JobCreate) -> JobResult:
    job = scheduler.create_job(body)
    if job.schedule.kind == "now":
        scheduler.start(job)
    return JobResult(ok=True, job=store.get_job(job.id) or job)


@router.get("")
async def list_jobs() -> JobList:
    return JobList(items=store.list_jobs())


@router.get("/{jid}")
async def get_job(jid: str) -> JobOne:
    job = store.get_job(jid)
    if job is None:
        raise HTTPException(404, {"ok": False, "message": "not found"})
    return JobOne(job=job)


@router.get("/{jid}/logs")
def job_logs(jid: str) -> JobLog:
    job = store.get_job(jid)
    if job is None:
        raise HTTPException(404, {"ok": False, "message": "not found"})
    return JobLog(jobId=jid, text=read(jid))


@router.post("/{jid}/run")
async def run_job(jid: str) -> JobResult:
    job = store.get_job(jid)
    if job is None:
        raise HTTPException(404, {"ok": False, "message": "not found"})
    return JobResult(ok=True, job=scheduler.start(job))


@router.post("/{jid}/cancel")
async def cancel_job(jid: str) -> JobResult:
    job = store.get_job(jid)
    if job is None:
        raise HTTPException(404, {"ok": False, "message": "not found"})
    updated = store.set_job(jid, status="cancelled")
    return JobResult(ok=True, job=updated or job)


runs = APIRouter(prefix="/api/v1/eval/runs", tags=["runs"])


@runs.get("")
async def list_runs(
    kind: SetKind | None = Query(default=None),
    page: int = Query(1, ge=1),
    limit: int = Query(20, ge=1, le=100),
) -> RunList:
    items, total = store.find_runs(kind, page, limit)
    return RunList(items=items, total=total, page=page, limit=limit, kind=kind)
