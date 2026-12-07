from fastapi import APIRouter, HTTPException

from app import clock, store
from app.schemas import ModelCfgIn, ModelCfgList, ModelCfgOne, ModelCfgPatch, Ok
from app.services.scheduler import uid

router = APIRouter(prefix="/api/v1/eval/models", tags=["models"])


def clean(name: str | None, mid: str | None, url: str | None) -> tuple[str, str, str]:
    title = (name or "").strip()
    model = (mid or "").strip()
    api = (url or "").strip()
    if not title or not model or not api:
        raise HTTPException(400, {"ok": False, "message": "name, modelId and apiUrl required"})
    return title, model, api


@router.get("")
def list_models() -> ModelCfgList:
    return ModelCfgList(items=store.list_cfgs())


@router.post("", status_code=201)
def create_model(body: ModelCfgIn) -> ModelCfgOne:
    name, mid, url = clean(body.name, body.modelId, body.apiUrl)
    key = (body.apiKey or "").strip() or None
    item = store.put_cfg(uid("mdl"), name, mid, url, key, clock.iso())
    return ModelCfgOne(item=item)


@router.put("/{cid}")
def update_model(cid: str, body: ModelCfgPatch) -> ModelCfgOne:
    current = store.get_cfg(cid)
    if current is None:
        raise HTTPException(404, {"ok": False, "message": "not found"})
    name, mid, url = clean(body.name or current.name, body.modelId or current.modelId, body.apiUrl or current.apiUrl)
    key = store.secret_of(cid)
    if isinstance(body.apiKey, str) and body.apiKey.strip():
        key = body.apiKey.strip()
    item = store.put_cfg(cid, name, mid, url, key, current.createdAt)
    return ModelCfgOne(item=item)


@router.delete("/{cid}")
def delete_model(cid: str) -> Ok:
    if not store.drop_cfg(cid):
        raise HTTPException(404, {"ok": False, "message": "not found"})
    return Ok(ok=True)
