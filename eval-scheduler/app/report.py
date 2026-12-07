from typing import Any

from app import store
from app.suite import KINDS, SETS


def mean(vals: list[float]) -> float | None:
    if not vals:
        return None
    return sum(vals) / len(vals)


def fold(mid: str, name: str, provider: str, rows: dict[str, Any]) -> dict[str, Any]:
    datasets = []
    buckets: dict[str, list[float]] = {kind: [] for kind in KINDS}
    for sid, title, kind in SETS:
        row = rows.get(sid)
        score = None if row is None else row["score"]
        n = 0 if row is None or row["n"] is None else int(row["n"])
        datasets.append({"id": sid, "name": title, "kind": kind, "score": score, "n": n})
        if score is not None:
            buckets[kind].append(float(score))
    dims = {kind: mean(buckets[kind]) for kind in KINDS}
    overall = mean([val for val in dims.values() if val is not None])
    return {
        "id": mid,
        "name": name,
        "provider": provider,
        "overall": overall,
        "dimensions": dims,
        "datasets": datasets,
    }


def group(rows: list[Any]) -> dict[tuple[str, str], dict[str, Any]]:
    out: dict[tuple[str, str], dict[str, Any]] = {}
    for row in rows:
        key = (str(row["provider"]), str(row["model_id"]))
        item = out.get(key)
        if item is None:
            item = {
                "id": str(row["model_id"]),
                "name": str(row["model_name"]),
                "provider": str(row["provider"]),
                "sets": {},
            }
            out[key] = item
        item["sets"][str(row["dataset_id"])] = row
    return out


def build(jid: str | None = None) -> dict[str, Any] | None:
    row = store.latest_exec(jid)
    if row is None:
        return None
    packed = group(store.list_scores(row["id"]))
    models = []
    seen: set[tuple[str, str]] = set()
    for item in store.load(row["models"], []):
        provider = str(item.get("provider") or "")
        mid = str(item.get("id") or "")
        key = (provider, mid)
        hit = packed.get(key)
        name = str(item.get("name") or mid)
        sets = hit["sets"] if hit else {}
        if hit:
            name = str(hit["name"] or name)
        models.append(fold(mid, name, provider, sets))
        seen.add(key)
    for key, hit in packed.items():
        if key in seen:
            continue
        models.append(fold(hit["id"], hit["name"], hit["provider"], hit["sets"]))
    return {
        "jobId": row["job_id"],
        "suite": "builtin",
        "createdAt": row["ended_at"] or row["created_at"],
        "models": models,
    }
