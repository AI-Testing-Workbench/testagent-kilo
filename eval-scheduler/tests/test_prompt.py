from app.schemas import ModelRef
from app.services.testagent import first_id, first_user, has_model, later_of, metrics_of, pack, settled, step_of, user_at


def test_first_user_skips_compaction():
    messages = [
        {
            "info": {"id": "msg_1", "role": "user"},
            "parts": [{"type": "compaction", "text": "old"}],
        },
        {
            "info": {"id": "msg_2", "role": "user"},
            "parts": [{"type": "text", "text": "生成登录用例"}],
        },
    ]
    assert first_user(messages) == "生成登录用例"


def test_user_at_uses_message_and_previous_user():
    messages = [
        {
            "info": {"id": "msg_1", "role": "user"},
            "parts": [{"type": "text", "text": "先生成登录用例"}],
        },
        {
            "info": {"id": "msg_2", "role": "assistant"},
            "parts": [{"type": "text", "text": "ok"}],
        },
        {
            "info": {"id": "msg_3", "role": "user"},
            "parts": [{"type": "text", "text": "生成排序算法"}],
        },
    ]
    assert user_at(messages) == "先生成登录用例"
    assert user_at(messages, "msg_3") == "生成排序算法"
    assert user_at(messages, "msg_2") == "先生成登录用例"
    assert user_at(messages, "msg_missing") == ""
    assert first_id(messages) == "msg_1"


def test_step_of_picks_completed_assistant_and_user_followup():
    messages = [
        {
            "info": {"id": "msg_1", "role": "user"},
            "parts": [{"type": "text", "text": "先生成登录用例"}],
        },
        {
            "info": {"id": "msg_2", "role": "assistant"},
            "parts": [
                {"id": "prt_a", "type": "step-start", "snapshot": "snap-a"},
                {"id": "prt_t", "type": "text", "text": "one"},
                {"id": "prt_tool", "type": "tool", "tool": "bash", "callID": "c1", "state": {"input": {"x": 1}}},
                {"id": "prt_f", "type": "step-finish", "reason": "stop"},
                {"id": "prt_b", "type": "step-start", "snapshot": "snap-b"},
                {"id": "prt_t2", "type": "text", "text": "two"},
                {"id": "prt_f2", "type": "step-finish", "reason": "end"},
            ],
        },
        {
            "info": {"id": "msg_3", "role": "user"},
            "parts": [{"type": "text", "text": "再改一版"}],
        },
        {
            "info": {"id": "msg_4", "role": "assistant"},
            "parts": [
                {"id": "prt_c", "type": "step-start", "snapshot": "snap-c"},
                {"id": "prt_t3", "type": "text", "text": "three"},
                {"id": "prt_f3", "type": "step-finish", "reason": "stop"},
            ],
        },
    ]
    first = step_of(messages)
    assert first is not None
    assert first["messageId"] == "msg_2"
    assert first["partId"] == "prt_a"
    assert first["script"]["text"] == "one"
    assert first["script"]["tools"] == [{"tool": "bash", "callID": "c1", "input": {"x": 1}}]
    assert step_of(messages, "msg_2", "snap-b")["partId"] == "prt_b"
    assert step_of(messages, "msg_1")["partId"] == "prt_a"
    assert step_of(messages, "msg_3")["messageId"] == "msg_4"
    assert step_of(messages, shot="snap-c")["partId"] == "prt_c"
    assert step_of(messages, "msg_missing") is None
    assert later_of(messages, "msg_2") == ["msg_2", "msg_3", "msg_4"]


def test_step_of_skips_unfinished_step():
    messages = [
        {
            "info": {"id": "msg_a", "role": "assistant"},
            "parts": [
                {"id": "prt_s", "type": "step-start", "snapshot": "snap"},
                {"id": "prt_t", "type": "text", "text": "working"},
            ],
        }
    ]
    assert step_of(messages) is None


def test_metrics_omit_empty_tools():
    messages = [
        {
            "info": {
                "id": "msg_a",
                "role": "assistant",
                "tokens": {"input": 10, "output": 4, "total": 14},
                "time": {"created": 100, "completed": 250},
            },
            "parts": [
                {"id": "p1", "type": "text", "text": "ok"},
                {
                    "id": "p2",
                    "type": "tool",
                    "tool": "bash",
                    "state": {"status": "error", "time": {"start": 110, "end": 180}},
                },
                {"id": "p3", "type": "tool", "tool": "question", "state": {"status": "completed"}},
            ],
        }
    ]
    metrics = metrics_of(messages)
    assert metrics.toolCalls == 2
    assert metrics.toolErrorCount == 1
    assert metrics.hitlCount == 1
    assert metrics.inputTokens == 10
    assert metrics.outputTokens == 4
    assert metrics.totalTokens == 14
    assert metrics.elapsedMs == 150
    assert metrics.completed is True


def test_pack_copies_config_providers_and_keys():
    cfg = {
        "provider": {
            "deepseek-v4": {
                "name": "deepseek-v4",
                "npm": "@ai-sdk/openai-compatible",
                "options": {"baseURL": "https://api.deepseek.com", "apiKey": "secret"},
                "models": {"deepseek-v4-flash": {"name": "deepseek-v4-flash", "reasoning": True}},
            },
            "test-llm": {"name": "Test LLM"},
        }
    }
    listed = {
        "all": [
            {"id": "test-llm", "source": "custom", "models": {}},
            {
                "id": "deepseek-v4",
                "source": "config",
                "key": "sk-live",
                "models": {"deepseek-v4-flash": {"name": "flash"}},
            },
        ]
    }
    providers, keys = pack(cfg, listed)
    assert "test-llm" not in providers
    assert providers["deepseek-v4"]["options"]["baseURL"] == "https://api.deepseek.com"
    assert "apiKey" not in providers["deepseek-v4"]["options"]
    assert keys == {"deepseek-v4": "sk-live"}
    assert has_model(listed, ModelRef(id="deepseek-v4-flash", name="flash", provider="deepseek-v4"))


def test_pack_uses_env_listed_when_config_empty():
    listed = {
        "all": [
            {"id": "test-llm", "source": "custom", "models": {}},
            {
                "id": "deepseek-v4",
                "source": "env",
                "key": "sk-env",
                "models": {
                    "deepseek-v4-flash": {
                        "name": "flash",
                        "api": {"npm": "@ai-sdk/openai-compatible"},
                    }
                },
            },
        ]
    }
    providers, keys = pack({}, listed)
    assert "test-llm" not in providers
    assert providers["deepseek-v4"]["models"]["deepseek-v4-flash"]["name"] == "flash"
    assert providers["deepseek-v4"]["npm"] == "@ai-sdk/openai-compatible"
    assert keys == {"deepseek-v4": "sk-env"}


def test_settled_needs_completed_assistant():
    assert settled([]) is False
    assert settled([{"info": {"role": "user"}, "parts": [{"type": "text", "text": "hi"}]}]) is False
    assert (
        settled(
            [
                {
                    "info": {"role": "assistant", "time": {"created": 1}},
                    "parts": [{"type": "text", "text": "working"}],
                }
            ]
        )
        is False
    )
    assert (
        settled(
            [
                {
                    "info": {"role": "assistant", "time": {"created": 1, "completed": 2}},
                    "parts": [{"type": "text", "text": "done"}],
                }
            ]
        )
        is True
    )


def test_settled_rejects_pending_tools():
    assert (
        settled(
            [
                {
                    "info": {"role": "assistant", "time": {"created": 1, "completed": 2}},
                    "parts": [
                        {
                            "type": "tool",
                            "tool": "bash",
                            "state": {"status": "running"},
                        }
                    ],
                }
            ]
        )
        is False
    )
