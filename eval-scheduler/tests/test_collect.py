from __future__ import annotations

import json

import httpx

from app.services.collect import as_dataset, fetch


ROW = {
    "id": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "sandboxId": "6668b92c-3d61-4abd-aef1-dabeab7d9e3d",
    "userId": "u-1001",
    "sessionId": "ses_dd488f343ffeKoAdTqyucPjJ83",
    "sessionTitle": "冒泡排序实现",
    "ruleIds": ["rid-python", "rid-java"],
    "ruleNames": ["命中python代码", "命中Java代码"],
    "matchCoords": [
        {
            "ruleId": "rid-python",
            "coords": [
                {
                    "field": "part.text",
                    "messageId": "msg_abc",
                    "partId": "prt_1",
                    "role": "assistant",
                    "start": 128,
                    "end": 151,
                    "line": 4,
                    "column": 12,
                    "match": "Traceback (most recent call last)",
                }
            ],
        }
    ],
    "createdAt": "2026-11-30 12:00:00",
    "updatedAt": "2026-11-30 12:10:00",
}


def test_as_dataset_maps_collection():
    item = as_dataset(ROW)
    assert item is not None
    assert item.id == ROW["id"]
    assert item.kind == "domain"
    assert item.tab == "review"
    assert item.status == "pending"
    assert item.sandboxId == ROW["sandboxId"]
    assert item.userId == "u-1001"
    assert item.sessionId == ROW["sessionId"]
    assert item.messageId == "msg_abc"
    assert item.title == "冒泡排序实现"
    assert item.skillName == "命中python代码、命中Java代码"
    assert item.createdAt == "2026-11-30T12:00:00+08:00"
    assert item.prompt is None
    assert item.snapshot is None
    assert item.directory == "/app"
    assert "命中python代码" in (item.skillContent or "")
    assert "msg_abc" in (item.skillContent or "")
    assert "Traceback" not in (item.skillContent or "")
    assert "Traceback" not in (item.detail or "")
    detail = json.loads(item.detail or "{}")
    assert detail["ruleNames"] == ["命中python代码", "命中Java代码"]
    assert "match" not in detail["matchCoords"][0]["coords"][0]


def test_as_dataset_collects_message_ids_and_snapshot():
    item = as_dataset(
        {
            **ROW,
            "status": "active",
            "matchCoords": [
                {
                    "ruleId": "session-tools",
                    "coords": [
                        {
                            "field": "tool.output",
                            "messageId": "msg_a",
                            "partId": "prt_a",
                            "role": "assistant",
                            "snapshot": "snap-a",
                            "start": 0,
                            "end": 0,
                            "line": 1,
                            "column": 1,
                        },
                        {
                            "field": "tool.output",
                            "messageId": "msg_a",
                            "partId": "prt_a2",
                            "role": "assistant",
                            "snapshot": "snap-a2",
                        },
                        {
                            "field": "tool.output",
                            "messageId": "msg_b",
                            "partId": "prt_b",
                            "role": "assistant",
                            "snapshot": "snap-b",
                        },
                    ],
                }
            ],
        }
    )
    assert item is not None
    assert item.messageId == "msg_a"
    assert item.messageIds == ["msg_a", "msg_b"]
    assert item.snapshot == "snap-a"
    detail = json.loads(item.detail or "{}")
    assert detail["matchCoords"][0]["coords"][0]["snapshot"] == "snap-a"


def test_as_dataset_keeps_directory():
    item = as_dataset({**ROW, "directory": "/app/biaobai"})
    assert item is not None
    assert item.directory == "/app/biaobai"
    item = as_dataset(
        {
            **ROW,
            "matchCoords": [
                {
                    "ruleId": "session-tools",
                    "coords": [
                        {
                            "field": "tool.output",
                            "messageId": "msg_a",
                            "directory": "/app/work",
                            "snapshot": "snap-a",
                        }
                    ],
                }
            ],
        }
    )
    assert item is not None
    assert item.directory == "/app/work"
    detail = json.loads(item.detail or "{}")
    assert detail["matchCoords"][0]["coords"][0]["directory"] == "/app/work"


def test_as_dataset_uses_remote_status():
    item = as_dataset({**ROW, "status": "active"})
    assert item is not None
    assert item.status == "active"
    assert item.tab == "view"


def test_as_dataset_uses_session_when_title_missing():
    item = as_dataset({**ROW, "sessionTitle": ""})
    assert item is not None
    assert item.title == ROW["sessionId"]


def test_as_dataset_skips_incomplete_rows():
    assert as_dataset({**ROW, "id": ""}) is None
    assert as_dataset({**ROW, "sessionId": ""}) is None


def test_review_list_pulls_collections(client, monkeypatch):
    monkeypatch.setattr("app.services.collect.fetch", lambda client=None, status=None: [ROW] if status == "pending" else [])
    res = client.get("/api/v1/eval/datasets", params={"kind": "review"})
    assert res.status_code == 200
    ids = [row["id"] for row in res.json()["items"]]
    assert ROW["id"] in ids
    assert "review-1" not in ids
    row = next(item for item in res.json()["items"] if item["id"] == ROW["id"])
    assert row["title"] == "冒泡排序实现"
    assert row["skillName"] == "命中python代码、命中Java代码"
    assert row["userId"] == "u-1001"
    assert row["sessionId"] == ROW["sessionId"]


def test_review_skips_active_and_rejected(client, monkeypatch):
    state = {"status": "pending"}

    def fake_fetch(client=None, status=None):
        if status == state["status"]:
            return [{**ROW, "status": state["status"]}]
        return []

    def fake_review(sid, action, client=None):
        assert sid == ROW["id"]
        state["status"] = "active" if action == "approve" else "rejected"
        return True

    monkeypatch.setattr("app.services.collect.fetch", fake_fetch)
    monkeypatch.setattr("app.services.collect.review", fake_review)
    assert client.post(f"/api/v1/eval/datasets/{ROW['id']}/review", json={"action": "approve"}).status_code == 200
    review = [row["id"] for row in client.get("/api/v1/eval/datasets", params={"kind": "review"}).json()["items"]]
    view = [row["id"] for row in client.get("/api/v1/eval/datasets", params={"kind": "view"}).json()["items"]]
    assert ROW["id"] not in review
    assert ROW["id"] in view
    client.delete(f"/api/v1/eval/datasets/{ROW['id']}")
    review = [row["id"] for row in client.get("/api/v1/eval/datasets", params={"kind": "review"}).json()["items"]]
    view = [row["id"] for row in client.get("/api/v1/eval/datasets", params={"kind": "view"}).json()["items"]]
    assert ROW["id"] not in review
    assert ROW["id"] not in view


def test_review_survives_manage_down(client, monkeypatch):
    def boom(client=None, status=None):
        raise RuntimeError("manage down")

    monkeypatch.setattr("app.services.collect.fetch", boom)
    res = client.get("/api/v1/eval/datasets", params={"kind": "review"})
    assert res.status_code == 502


def test_view_survives_manage_down(client, monkeypatch):
    def boom(client=None, status=None):
        raise RuntimeError("manage down")

    monkeypatch.setattr("app.services.collect.fetch", boom)
    res = client.get("/api/v1/eval/datasets", params={"kind": "view"})
    assert res.status_code == 200
    ids = [row["id"] for row in res.json()["items"]]
    assert "view-1" in ids


def test_review_manage_down_returns_502(client, monkeypatch):
    def boom(sid, action, client=None):
        raise RuntimeError("manage down")

    monkeypatch.setattr("app.services.collect.review", boom)
    res = client.post(f"/api/v1/eval/datasets/{ROW['id']}/review", json={"action": "approve"})
    assert res.status_code == 502


def test_fetch_paginates(db, monkeypatch):
    monkeypatch.setenv("MANAGE_BASE_URL", "http://manage.test")
    from app.config import settings

    settings.cache_clear()
    first = [{**ROW, "id": f"{i:032x}", "sessionId": f"ses_{i}"} for i in range(200)]
    second = [{**ROW, "id": f"{i:032x}", "sessionId": f"ses_{i}"} for i in range(200, 201)]

    def handler(request: httpx.Request) -> httpx.Response:
        offset = int(request.url.params.get("offset") or 0)
        assert request.url.params.get("status") == "pending"
        chunk = first if offset == 0 else second
        return httpx.Response(
            200,
            json={
                "returnCode": "SUC0000",
                "errorMsg": None,
                "body": {"total": 201, "limit": 200, "offset": offset, "collections": chunk},
            },
        )

    with httpx.Client(transport=httpx.MockTransport(handler)) as http:
        rows = fetch(http, "pending")
    assert len(rows) == 201
    assert rows[0]["sessionId"] == "ses_0"
    assert rows[-1]["sessionId"] == "ses_200"
