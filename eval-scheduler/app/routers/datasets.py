import logging

from fastapi import APIRouter, HTTPException, Query

from app import store
from app.schemas import Dataset, DatasetList, Kind, Ok, ReviewBody
from app.services import collect, evalscope, skillsbench

router = APIRouter(prefix="/api/v1/eval/datasets", tags=["datasets"])
log = logging.getLogger(__name__)


@router.get("", response_model=DatasetList)
def list_datasets(kind: Kind = Query(default="view")) -> DatasetList:
    if kind == "review":
        try:
            return DatasetList(items=collect.listed("pending"))
        except Exception as err:
            raise HTTPException(502, {"ok": False, "message": str(err)}) from err
    if kind == "view":
        remote = []
        try:
            remote = collect.listed("active")
        except Exception as err:
            log.warning("list active collections failed: %s", err)
        seen = {item.id for item in remote}
        local = [item for item in store.list_datasets("view") if item.id not in seen]
        return DatasetList(items=remote + local)
    if kind == "evalscope":
        try:
            remote = evalscope.listed()
        except Exception as err:
            raise HTTPException(502, {"ok": False, "message": str(err)}) from err
        if remote is None:
            return DatasetList(items=store.list_datasets("evalscope"))
        hidden = store.rejected_ids("evalscope")
        return DatasetList(items=[item for item in remote if item.id not in hidden])
    if kind == "skillsbench":
        try:
            remote = skillsbench.listed()
        except Exception as err:
            raise HTTPException(502, {"ok": False, "message": str(err)}) from err
        if remote is None:
            return DatasetList(items=store.list_datasets("skillsbench"))
        hidden = store.rejected_ids("skillsbench")
        return DatasetList(items=[item for item in remote if item.id not in hidden])
    return DatasetList(items=store.list_datasets(kind))


@router.delete("/{sid}")
def delete_dataset(sid: str) -> Ok:
    return _review(sid, "reject")


@router.post("/{sid}/review")
def review_dataset(sid: str, body: ReviewBody) -> Ok:
    return _review(sid, body.action)


def _review(sid: str, action: str) -> Ok:
    try:
        if collect.review(sid, action):
            return Ok(ok=True)
    except Exception as err:
        raise HTTPException(502, {"ok": False, "message": str(err)}) from err
    item = store.review_dataset(sid, action)
    if item is None:
        if action != "reject":
            raise HTTPException(404, {"ok": False, "message": "not found"})
        remote = _remote(sid)
        if remote is None:
            raise HTTPException(404, {"ok": False, "message": "not found"})
        remote.status = "rejected"
        store.put_dataset(remote)
        return Ok(ok=True)
    return Ok(ok=True)


def _remote(sid: str) -> Dataset | None:
    fail: Exception | None = None
    for lookup in (evalscope.one, skillsbench.one):
        try:
            hit = lookup(sid)
        except Exception as err:
            fail = err
            continue
        if hit is not None:
            return hit
    if fail is not None:
        raise HTTPException(502, {"ok": False, "message": str(fail)}) from fail
    return None
